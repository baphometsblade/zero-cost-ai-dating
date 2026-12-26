/* Editing your own profile, and the settings that change the app around you. */
'use strict';

const MARKER = ' Edited by the e2e suite.';

/**
 * The unread count the store holds for the signed-in account, beside what the
 * nav's Matches badge says. The count comes from a subscription of the test's
 * own to the store's shared match stream. In demo mode, the only one this spec
 * runs in, the shell subscribes to that stream (or, with the switch off,
 * paints the badge empty) inside the task that dispatches DOMContentLoaded.
 * The page's own setup starts before it in that same task: app.js runs while
 * the document is still loading, so the page's onReady callback is queued
 * first, and the demo store answers on microtasks, so the dashboard has drawn
 * its deck by the time the shell's turn comes. What the order cannot change is
 * that the task is over before the test acts on anything the page drew. The
 * stream hands rows to its subscribers in the order they came, a late one from
 * the rows it already delivered — so when this one's first rows arrive, the
 * shell has had the same rows and painted them, or chosen not to. Call it once
 * the page has drawn something of its own. No wait stands in for that.
 * @param {Object} page a Playwright Page on a signed-in page
 * @returns {Promise<{unread:number, badge:string|null}>}
 */
function unreadAgainstBadge(page) {
  return page.evaluate(function () {
    return new Promise(function (resolve) {
      let stop = null;
      stop = window.ZC.store.listenMatches(window.ZC.auth.current.uid, function (rows) {
        let unread = 0;
        rows.forEach(function (row) { unread += Math.max(0, Number(row && row.unread) || 0); });
        const badge = document.querySelector('[data-badge="matches"]');
        if (stop) stop();
        resolve({ unread: unread, badge: badge ? badge.textContent.trim() : null });
      });
    });
  });
}

module.exports = {
  title: 'Profile editing and settings',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    // The control for the notifications check further down: with the switch
    // in its default place, the badge carries the count the store holds. It is
    // what makes an empty badge there mean the switch, not a badge that was
    // never painted or a demo account with nothing unread.
    const notifyOnBadge = await unreadAgainstBadge(page);
    t.check('with in-app notifications on, the Matches badge carries the unread count',
      notifyOnBadge.unread > 0 && notifyOnBadge.badge === String(notifyOnBadge.unread),
      JSON.stringify(notifyOnBadge));

    /* ---- profile ---- */
    await page.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const loaded = await page.evaluate(function () {
      return {
        bio: document.getElementById('input-bio').value,
        name: document.getElementById('input-name').value,
        interests: document.querySelectorAll('#interest-groups input:checked').length
      };
    });
    t.check('the profile form loads the signed-in account', loaded.name.trim().length > 0, loaded.name);
    t.check('the profile loads its existing bio', loaded.bio.length > 0, 'bio chars=' + loaded.bio.length);
    t.check('the profile loads its existing interests', loaded.interests > 0, 'interests=' + loaded.interests);

    /* ---- an interest ticked and unticked again ---- */

    // The demo account stores its interests in an order of its own, not the
    // table's, and a chip pressed used to read the whole list off the chips
    // in the table's order. So Camping ticked and unticked again, which
    // changes nothing, left "Unsaved changes.", Discard on and the preview's
    // chips reordered. From the keyboard, as a chip is ticked: the box inside
    // it, and Space. If the round trip leaves anything to discard, it is
    // discarded, so what follows starts from the stored document either way.
    await page.waitForLoadState('load');
    const chipState = function () {
      return page.evaluate(function () {
        return {
          status: document.getElementById('save-status').textContent.trim(),
          discard: document.getElementById('discard-btn').disabled ? 'off' : 'on',
          preview: Array.prototype.map.call(document.querySelectorAll('#preview-tags .swipe-tag'), function (tag) {
            return tag.textContent.trim();
          }).join(' | ')
        };
      });
    };
    const chipsLoaded = await chipState();
    const chipOrder = await page.evaluate(function () {
      return {
        stored: JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users))[window.ZC.auth.current.uid].profile.interests.join(','),
        table: Array.prototype.map.call(document.querySelectorAll('#interest-groups input:checked'), function (box) {
          return box.value;
        }).join(',')
      };
    });
    await page.focus('#interest-groups input[value="camping"]');
    await page.keyboard.press('Space');
    const chipTicked = await chipState();
    await page.keyboard.press('Space');
    const chipBack = await chipState();
    if (chipBack.discard === 'on') {
      await page.click('#discard-btn');
      await h.clickModalAction(page, 'Discard');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    }
    t.check('an interest ticked and unticked again leaves "Everything here is saved.", Discard off and the preview\'s chips in their order',
      chipOrder.stored !== chipOrder.table &&
        chipTicked.status === 'Unsaved changes.' && chipTicked.discard === 'on' &&
        chipBack.status === chipsLoaded.status && chipBack.status === 'Everything here is saved.' &&
        chipBack.discard === 'off' && chipBack.preview === chipsLoaded.preview,
      JSON.stringify({ order: chipOrder, loaded: chipsLoaded, ticked: chipTicked, back: chipBack }));

    // The same the other way round: Hiking, the first interest stored,
    // unticked and ticked again. Put last, it left "Unsaved changes.",
    // Discard on and Hiking out of the six chips the preview shows.
    await page.focus('#interest-groups input[value="hiking"]');
    await page.keyboard.press('Space');
    const storedOff = await chipState();
    await page.keyboard.press('Space');
    const storedBack = await chipState();
    if (storedBack.discard === 'on') {
      await page.click('#discard-btn');
      await h.clickModalAction(page, 'Discard');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    }
    t.check('and a stored interest unticked and ticked again leaves the same, its chip back in its place',
      storedOff.status === 'Unsaved changes.' && storedOff.discard === 'on' &&
        storedBack.status === 'Everything here is saved.' && storedBack.discard === 'off' &&
        storedBack.preview === chipsLoaded.preview,
      JSON.stringify({ loaded: chipsLoaded, off: storedOff, back: storedBack }));

    /* ---- right-to-left words in the preview ---- */

    // The preview is the deck's card for the person writing it, and its name
    // and bio took the page's left-to-right: typed in, "נועה ל." had its period
    // drawn first, at the right edge where its reader starts, and "אני אוהבת
    // jazz וגם קפה!" ("I love jazz and coffee!") read from its "!" and its last
    // clause. Each word's place is measured and read from the right
    // (harness.drawnAsWritten). The boxes get back what they held before
    // anything is saved.
    const RTL_TEXT = 'אני אוהבת jazz וגם קפה!';
    const RTL_NAME = 'נועה ל.';
    const preview = {};
    try {
      await page.fill('#input-name', RTL_NAME);
      await page.fill('#input-bio', RTL_TEXT);
      preview.shown = await page.waitForFunction(function (want) {
        return document.getElementById('preview-name').textContent === want.name &&
          document.getElementById('preview-bio').textContent === want.bio;
      }, { name: RTL_NAME, bio: RTL_TEXT }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      preview.name = await h.drawnAsWritten(page, '#preview-name', RTL_NAME);
      preview.bio = await h.drawnAsWritten(page, '#preview-bio', RTL_TEXT);
    } finally {
      await page.fill('#input-name', loaded.name);
      await page.fill('#input-bio', loaded.bio);
    }
    const shownInPreview = function (drawn) {
      return drawn && drawn.read.length ? JSON.stringify(drawn.read.join(' / ')) : 'not drawn';
    };
    t.check('right-to-left words are drawn in their own direction in the preview: a name and a bio typed into the editor',
      preview.shown && !!preview.name && preview.name.ok && !!preview.bio && preview.bio.ok,
      'read from the right: name ' + shownInPreview(preview.name) + ', bio ' + shownInPreview(preview.bio) +
        (preview.shown ? '' : '; the preview never showed what was typed'));

    // And a bio typed as two lines, one in each direction. The box keeps the
    // line break, but the preview drew the bio as one paragraph, in the
    // direction its first line gave the whole of it: under "שלום!", "See you
    // at the cafe, ok?" had its "?" first, and under "Hi, I am Noa!" the
    // Hebrew line read from its last clause. Each line is read from the side
    // its own first letter starts it on, and the box gets back what it held.
    const TWO_LINE_BIOS = ['שלום!\nSee you at the cafe, ok?', 'Hi, I am Noa!\n' + RTL_TEXT];
    const previewLines = [];
    try {
      for (let i = 0; i < TWO_LINE_BIOS.length; i += 1) {
        await page.fill('#input-bio', TWO_LINE_BIOS[i]);
        const shownLines = await page.waitForFunction(function (want) {
          return document.getElementById('preview-bio').textContent === want;
        }, TWO_LINE_BIOS[i], { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        previewLines.push(shownLines ? await h.drawnAsWritten(page, '#preview-bio', TWO_LINE_BIOS[i]) : null);
      }
    } finally {
      await page.fill('#input-bio', loaded.bio);
    }
    t.check('and a bio typed as two lines, one in each direction, has each line drawn in its own direction in the preview',
      previewLines.length === TWO_LINE_BIOS.length && previewLines.every(function (drawn) { return !!drawn && drawn.ok; }),
      'each line read from its own side: ' + previewLines.map(function (drawn) {
        return drawn && drawn.read.length ? JSON.stringify(drawn.read) : 'not drawn';
      }).join(', '));

    // And a name written left to right, the way the seed writes its names, is
    // drawn as before, its period at its end. The check of right-to-left words
    // holds only that half: with dir="rtl" in place of "auto" on the
    // preview's name, it still passed, and "Maya O." read ". Maya O" from
    // the left, its period first. Read from the left, and the box gets back
    // what it held.
    const LTR_NAME = 'Maya O.';
    let previewLtr = null;
    try {
      await page.fill('#input-name', LTR_NAME);
      const shownLtr = await page.waitForFunction(function (want) {
        return document.getElementById('preview-name').textContent === want;
      }, LTR_NAME, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      previewLtr = shownLtr ? await h.drawnAsWritten(page, '#preview-name', LTR_NAME) : null;
    } finally {
      await page.fill('#input-name', loaded.name);
    }
    t.check('and a name written left to right is drawn as before in the preview, its period at its end',
      !!previewLtr && previewLtr.ok,
      'read from the left: ' + shownInPreview(previewLtr) + (previewLtr ? '' : '; the preview never showed what was typed'));

    // And the boxes they are typed in. The name, the pronouns, the bio and the
    // location label are a person's own words, and each box kept the page's
    // left-to-right while it held a Hebrew name or sentence. A box has no text
    // to measure, so its computed direction is read, as the composer's is in
    // 03-matches: right-to-left with Hebrew typed in it, and left-to-right
    // with English, so dir="rtl" in place of "auto" fails as well. Each box
    // gets back what it held.
    const BOXES = [
      ['#input-name', RTL_NAME, LTR_NAME],
      ['#input-pronouns', 'היא/שלה', 'she/her'],
      ['#input-bio', RTL_TEXT, 'Cold water swimming and bad sci-fi.'],
      ['#input-location', 'תל אביב', 'Portland, OR']
    ];
    const boxes = [];
    const boxDirection = function (selector) {
      return page.$eval(selector, function (node) { return getComputedStyle(node).direction; });
    };
    for (const box of BOXES) {
      const was = await page.inputValue(box[0]);
      try {
        await page.fill(box[0], box[1]);
        const hebrew = await boxDirection(box[0]);
        await page.fill(box[0], box[2]);
        boxes.push({ box: box[0].replace('#input-', ''), hebrew: hebrew, english: await boxDirection(box[0]) });
      } finally {
        await page.fill(box[0], was);
      }
    }
    t.check('and the boxes for the name, the pronouns, the bio and the location label take the direction of what is typed in them: right to left with Hebrew, left to right with English',
      boxes.length === BOXES.length && boxes.every(function (read) { return read.hebrew === 'rtl' && read.english === 'ltr'; }),
      'with Hebrew, then English: ' + boxes.map(function (read) { return read.box + ' ' + read.hebrew + ', ' + read.english; }).join('; '));

    // And the header above the editor, which follows what is typed. Its name
    // took the page's left-to-right: "נועה ל." had its period drawn first, at
    // its right, where its reader starts, at 390x844 and at 1280x800. Its
    // line of facts, "31 years old · <pronouns> · <place>", quoted the place
    // with nothing around it: "תל אביב, Israel" read "Israel , תל אביב" from
    // the right, and Hebrew pronouns before it, "היא/שלה", ran into it, so the
    // two were drawn in each other's place. The preview's pill "📍 תל אביב,
    // Israel" read the place the same way. The name is read on its own
    // (harness.drawnAsWritten), and "Maya O." from the left, so dir="rtl" in
    // place of "auto" fails as well. The place is read as quoted, in its
    // place (harness.quotedAsWritten), with the pronouns typed too, a word
    // that has to stay in front of it. The account's own coordinates stay
    // behind the label typed. The boxes get back what they held, and the
    // reads have an error slot of their own.
    const PLACE = 'תל אביב, Israel';
    const header = { shown: [] };
    const headerWas = {
      name: await page.inputValue('#input-name'),
      pronouns: await page.inputValue('#input-pronouns'),
      location: await page.inputValue('#input-location')
    };
    try {
      const nameShown = async function (label, name) {
        await page.fill('#input-name', name);
        const drawn = await page.waitForFunction(function (want) {
          return document.getElementById('hero-name').textContent === want;
        }, name, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        header.shown.push({ label: label, drawn: drawn ? await h.drawnAsWritten(page, '#hero-name', name) : null });
      };
      await nameShown('header name', RTL_NAME);
      // Where the Hebrew name is drawn, for the check of its place below.
      header.placed = await page.evaluate(function (want) {
        const name = document.getElementById('hero-name');
        if (!name || name.textContent !== want) return null;
        const extent = function (node) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          return [box.left, box.right];
        };
        return { name: extent(name), facts: extent(document.getElementById('hero-meta'))[0] };
      }, RTL_NAME);
      await nameShown('English header name', LTR_NAME);
      await page.fill('#input-pronouns', 'היא/שלה');
      await page.fill('#input-location', PLACE);
      const placed = await page.waitForFunction(function (want) {
        const facts = document.getElementById('hero-meta');
        const pill = Array.prototype.filter.call(document.querySelectorAll('#preview-meta .pill'), function (node) {
          return node.textContent.replace(/[\u2066-\u2069]/g, '') === '📍 ' + want;
        })[0];
        if (pill) pill.dataset.zcPlace = '1';
        return !!pill && facts.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) !== -1;
      }, PLACE, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      header.shown.push({ label: 'header facts', drawn: placed ? await h.quotedAsWritten(page, '#hero-meta', PLACE) : null });
      header.shown.push({
        label: 'preview pill',
        drawn: placed ? await h.quotedAsWritten(page, '#preview-meta [data-zc-place="1"]', PLACE) : null
      });
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      header.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-name', headerWas.name);
      await page.fill('#input-pronouns', headerWas.pronouns);
      await page.fill('#input-location', headerWas.location);
    }
    const headerAsWritten = function (one) { return !!one.drawn && one.drawn.ok; };
    // The ones not drawn as written first, each as its reader reads it: the
    // runner shows 160 characters, which leaves no room for their lines.
    const headerShown = header.shown.slice().sort(function (a, b) {
      return (headerAsWritten(a) ? 1 : 0) - (headerAsWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return one.label + (drawn.ok ? ' ' : ' NOT ') + JSON.stringify(typeof drawn.read === 'string' ? drawn.read : drawn.read.join(' / '));
    });
    t.check('and the header draws the name typed in its own direction, a Hebrew one read from the right and an English one from the left, and its line of facts and the preview\'s pill the place, in its place',
      !header.error && header.shown.length === 4 && header.shown.every(headerAsWritten),
      (header.error ? header.error + '; ' : '') + headerShown.join(', '));

    // And where that name is drawn. With dir="auto" on the <p> that holds
    // it, a block, the Hebrew name was lined up on the side its direction
    // starts on and left the column's left edge, where the line of facts
    // under it starts: "נועה ל." was drawn at x=1084-1151 at 1280x800, with
    // the facts at 237, and at 282-349 at 390x844, with the facts at 41. The
    // order of its words was right, so the check above passed. Each left
    // edge is measured with a DOM Range, while the name is shown in the steps
    // above, and they have to be the same to the pixel. A failure after that
    // is the check above's to report.
    const placed = header.placed;
    t.check('and the header keeps a name written right to left at the left of its column, where its line of facts starts',
      !!placed && Math.abs(placed.name[0] - placed.facts) < 1,
      placed
        ? 'the name drawn at x=' + Math.round(placed.name[0]) + '-' + Math.round(placed.name[1]) +
          ', its line of facts from x=' + Math.round(placed.facts)
        : (header.error || 'the name typed was not shown'));

    // And a name too long for the header's column with no space to break at
    // there. Typed into the editor at 390x844, 40 Hebrew letters ran from
    // x=41 to 624 and 40 "W" from 41 to 973, past the header card's right
    // edge, and the page scrolled sideways: 624 and 973px wide in a 390px
    // window. Twenty "W", a space and nineteen more broke at the space, and
    // the first twenty still ran to 507. At 1280x800 the card held all
    // three, while 40 "W" ran from x=237 to 1169, past the name's column at
    // 1151, where it now breaks. Each is typed in turn, and once the header
    // shows it, the name's extent is measured with a DOM Range: it has to
    // stay inside its column (.profile-name), which lies inside the header
    // card, and the page no wider than its window. Measured against the card
    // alone, this check passed at 1280x800 with the name left unbroken. The
    // box gets back what it held, and the reads have an error slot of their
    // own.
    const LONG_NAMES = [
      ['40 Hebrew letters', 'א'.repeat(40)],
      ['40 W', 'W'.repeat(40)],
      ['20 W, a space and 19 W', 'W'.repeat(20) + ' ' + 'W'.repeat(19)]
    ];
    const longRead = [];
    let longError = null;
    const longWas = await page.inputValue('#input-name');
    try {
      for (const one of LONG_NAMES) {
        await page.fill('#input-name', one[1]);
        await page.waitForFunction(function (want) {
          return document.getElementById('hero-name').textContent === want;
        }, one[1], { timeout: 5000 });
        longRead.push(Object.assign({ label: one[0] }, await page.evaluate(function () {
          const shown = document.getElementById('hero-name');
          const range = document.createRange();
          range.selectNodeContents(shown);
          const name = range.getBoundingClientRect();
          const column = shown.closest('.profile-name').getBoundingClientRect();
          const card = document.querySelector('.profile-hero').getBoundingClientRect();
          const scroller = document.scrollingElement;
          return {
            name: [Math.round(name.left), Math.round(name.right)],
            column: [Math.round(column.left), Math.round(column.right)],
            card: [Math.round(card.left), Math.round(card.right)],
            page: scroller.scrollWidth,
            window: scroller.clientWidth
          };
        })));
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      longError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-name', longWas);
    }
    const fits = function (one) {
      return one.name[0] >= one.column[0] && one.name[1] <= one.column[1] &&
        one.name[0] >= one.card[0] && one.name[1] <= one.card[1] && one.page <= one.window;
    };
    // A name that does not fit is named first: the runner shows 160
    // characters.
    t.check('and the header keeps a long name with no space to break at inside its column and its card, and the page from scrolling sideways',
      !longError && longRead.length === LONG_NAMES.length && longRead.every(fits),
      (longError ? longError + '; ' : '') + longRead.slice().sort(function (a, b) {
        return (fits(a) ? 1 : 0) - (fits(b) ? 1 : 0);
      }).map(function (one) {
        return (fits(one) ? '' : 'NOT ') + one.label + ' at x=' + one.name[0] + '-' + one.name[1] +
          ' in its column at ' + one.column[0] + '-' + one.column[1] + ' and a card at ' + one.card[0] + '-' + one.card[1] +
          ', the page ' + one.page + 'px in ' + one.window;
      }).join('; '));

    // And the same name where others are shown it. In "Why this card, in
    // full" on the deck, and in Settings' list of reports, a name is the
    // first thing in a row that cannot get narrower than the name. Written
    // past the store as 40 "W" for everybody but this account, at 390x844 the
    // name ran from x=33 to 711 in the panel, which ends at 357, and from 41
    // to 719 in the list, which ends at 349, and each page scrolled sideways,
    // 711 and 719px wide in a 390px window. So, in a session of its own,
    // Devin is reported through the store, everybody but this account is
    // given that name the same way, as another account's client can store it,
    // and the panel and the list are read: the name, measured with a DOM
    // Range, has to stay inside the panel and the list, and each page no
    // wider than its window.
    const elsewhereRead = [];
    let elsewhereError = null;
    const elsewhereSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = elsewhereSession.page;
      await h.signIn(p, ctx.base);
      await p.evaluate(async function (long) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const devin = (await store.getMatches(me)).filter(function (m) { return /devin/.test(m.otherUid); })[0];
        await store.reportUser(me, devin.otherUid, 'other', '');
        const users = JSON.parse(localStorage.getItem(store.KEYS.users));
        Object.keys(users).forEach(function (uid) { if (uid !== me) users[uid].displayName = long; });
        localStorage.setItem(store.KEYS.users, JSON.stringify(users));
      }, 'W'.repeat(40));
      // The name's extent and its column's, and the page's width.
      const extent = function (nameSelector, columnSelector) {
        return p.evaluate(function (want) {
          const name = document.querySelector(want.name);
          const range = document.createRange();
          range.selectNodeContents(name);
          const drawn = range.getBoundingClientRect();
          const column = document.querySelector(want.column).getBoundingClientRect();
          const scroller = document.scrollingElement;
          return {
            text: name.textContent,
            name: [Math.round(drawn.left), Math.round(drawn.right)],
            column: [Math.round(column.left), Math.round(column.right)],
            page: scroller.scrollWidth,
            window: scroller.clientWidth
          };
        }, { name: nameSelector, column: columnSelector });
      };
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
      await p.click('#btn-info');
      await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
      elsewhereRead.push(Object.assign({ label: 'the deck\'s panel' }, await extent('#details-body strong', '#details-body')));
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#reports-list li strong', { state: 'attached', timeout: 5000 });
      elsewhereRead.push(Object.assign({ label: 'Settings\' list' }, await extent('#reports-list li strong', '#reports-list')));
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      elsewhereError = String(err && err.message || err).split('\n')[0];
    } finally {
      await elsewhereSession.context.close();
    }
    const fitsElsewhere = function (one) {
      return one.text === 'W'.repeat(40) && one.name[0] >= one.column[0] && one.name[1] <= one.column[1] && one.page <= one.window;
    };
    t.check('and a long name with no space to break at stays inside "Why this card, in full" on the deck and inside Settings\' list of reports, and neither page scrolls sideways',
      !elsewhereError && elsewhereRead.length === 2 && elsewhereRead.every(fitsElsewhere) && elsewhereSession.errors.length === 0,
      (elsewhereError ? elsewhereError + '; ' : '') + (elsewhereSession.errors.length ? elsewhereSession.errors[0] + '; ' : '') +
        elsewhereRead.map(function (one) {
          return (fitsElsewhere(one) ? '' : 'NOT ') + one.label + ' at x=' + one.name[0] + '-' + one.name[1] +
            ' in ' + one.column[0] + '-' + one.column[1] + ', the page ' + one.page + 'px in ' + one.window;
        }).join('; '));

    // And the same name in the dialogs that quote it, in a title or a line
    // of the body, which broke it nowhere. With Devin reported and 40 "W"
    // given to everybody but this account, at 390x844 a conversation's menu,
    // whose title is the name, drew it from x=44 to 798 in a dialog at
    // 20-370 and pushed the close button out to 810-853, where the dialog's
    // edge hid it; the report dialog's title and the question before a block
    // did the same, and the retract question and the question before a
    // block ran to 605 and 598 in a body that scrolled sideways, 596 and
    // 589px wide in 356. At 1280x800 the titles ran to 1183 and 1193 in a
    // dialog at 405-875. So, in a session of its own with the store written
    // as above, four are opened in turn: the retract question from
    // Settings' list, and from Devin's conversation its menu, the report
    // dialog and the question before a block. In each, the name has to be
    // quoted, the title and the lines of the body drawn inside the dialog,
    // measured with a DOM Range, the close button inside it too, and
    // neither the head nor the body wider than it shows.
    const dialogRead = [];
    let dialogError = null;
    const dialogSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = dialogSession.page;
      await h.signIn(p, ctx.base);
      const devinMatch = await p.evaluate(async function (long) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const devin = (await store.getMatches(me)).filter(function (m) { return /devin/.test(m.otherUid); })[0];
        await store.reportUser(me, devin.otherUid, 'other', '');
        const users = JSON.parse(localStorage.getItem(store.KEYS.users));
        Object.keys(users).forEach(function (uid) { if (uid !== me) users[uid].displayName = long; });
        localStorage.setItem(store.KEYS.users, JSON.stringify(users));
        return devin.matchId;
      }, 'W'.repeat(40));
      // The open dialog as drawn: where its title and the lines of its body
      // reach together, its close button, and how wide its head and body
      // are against what they show.
      const readDialog = async function (label) {
        dialogRead.push(Object.assign({ label: label }, await p.evaluate(function (name) {
          const dialog = document.querySelector('.modal-backdrop .modal');
          const round = function (box) { return [Math.round(box.left), Math.round(box.right)]; };
          const lines = [dialog.querySelector('.modal-title')]
            .concat(Array.prototype.slice.call(dialog.querySelectorAll('.modal-body p')))
            .filter(function (line) { return line.textContent.trim() !== ''; });
          const drawn = lines.map(function (line) {
            const range = document.createRange();
            range.selectNodeContents(line);
            return round(range.getBoundingClientRect());
          });
          const head = dialog.querySelector('.modal-head');
          const body = dialog.querySelector('.modal-body');
          const close = dialog.querySelector('.modal-close');
          const scroller = document.scrollingElement;
          return {
            quoted: lines.some(function (line) { return line.textContent.indexOf(name) !== -1; }),
            dialog: round(dialog.getBoundingClientRect()),
            text: drawn.length
              ? [Math.min.apply(null, drawn.map(function (x) { return x[0]; })), Math.max.apply(null, drawn.map(function (x) { return x[1]; }))]
              : null,
            close: close ? round(close.getBoundingClientRect()) : null,
            head: [head.scrollWidth, head.clientWidth],
            body: [body.scrollWidth, body.clientWidth],
            page: scroller.scrollWidth,
            window: scroller.clientWidth
          };
        }, 'W'.repeat(40))));
      };
      // Close the dialog that is up, and see it go.
      const cancel = async function () {
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Cancel');
        await p.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 5000 });
      };
      // Open the conversation's menu, and with `action`, the dialog that one
      // of its buttons opens in its place, which holds `holds`.
      const menu = async function (action, holds) {
        await p.click('#chat-menu');
        await p.waitForSelector('.modal-backdrop .modal-title', { timeout: 5000 });
        if (!action) return;
        const shown = await p.$('.modal-backdrop');
        await h.waitOutRun(p);
        await h.clickModalAction(p, action);
        await p.waitForFunction(function (was) { return !was.isConnected; }, shown, { timeout: 5000 });
        await p.waitForSelector('.modal-backdrop ' + holds, { timeout: 5000 });
      };
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#reports-list li button', { state: 'attached', timeout: 5000 });
      await p.locator('#reports-list li button').first().click();
      await p.waitForSelector('.modal-backdrop .modal-body p', { timeout: 5000 });
      await readDialog('the retract question');
      await cancel();
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#match-list .match-row[data-match-id="' + devinMatch + '"]', { timeout: 5000 });
      await p.click('#match-list .match-row[data-match-id="' + devinMatch + '"]');
      await p.waitForFunction(function () { return !document.getElementById('chat').classList.contains('hidden'); }, null, { timeout: 5000 });
      await menu(null);
      await readDialog('the conversation\'s menu');
      await h.waitOutRun(p);
      await h.clickModalAction(p, 'Close');
      await p.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 5000 });
      await menu('Report', 'textarea');
      await readDialog('the report dialog');
      await cancel();
      await menu('Block and unmatch', '.modal-body p');
      await readDialog('the question before a block');
      await cancel();
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      dialogError = String(err && err.message || err).split('\n')[0];
    } finally {
      await dialogSession.context.close();
    }
    const dialogFits = function (one) {
      return one.quoted && !!one.text && one.text[0] >= one.dialog[0] && one.text[1] <= one.dialog[1] &&
        !!one.close && one.close[0] >= one.dialog[0] && one.close[1] <= one.dialog[1] &&
        one.head[0] <= one.head[1] && one.body[0] <= one.body[1] && one.page <= one.window;
    };
    // A dialog the name does not fit is named first: the runner shows 160
    // characters.
    t.check('and a long name with no space to break at stays inside the dialogs that quote it, the retract question in Settings and a conversation\'s menu, report dialog and question before a block, with each one\'s close button inside it and nothing in it scrolling sideways',
      !dialogError && dialogRead.length === 4 && dialogRead.every(dialogFits) && dialogSession.errors.length === 0,
      (dialogError ? dialogError + '; ' : '') + (dialogSession.errors.length ? dialogSession.errors[0] + '; ' : '') +
        dialogRead.slice().sort(function (a, b) { return (dialogFits(a) ? 1 : 0) - (dialogFits(b) ? 1 : 0); }).map(function (one) {
          return (dialogFits(one) ? '' : 'NOT ') + one.label + (one.quoted ? '' : ', without the name,') +
            ' drawn at x=' + (one.text ? one.text.join('-') : 'nothing') + ' with its close button at ' + (one.close ? one.close.join('-') : 'nothing') +
            ' in a dialog at ' + one.dialog.join('-') + ', its head ' + one.head[0] + 'px in ' + one.head[1] +
            ' and body ' + one.body[0] + 'px in ' + one.body[1] + ', the page ' + one.page + 'px in ' + one.window;
        }).join('; '));

    // And the pronouns, in the header's line of facts and in the preview's
    // pill, which holds nothing else. Written right to left first and then
    // in English, "היא / she" took the page's left-to-right in both and read
    // "she / היא" from the right, at 390x844 and at 1280x800; "היא/שלה" above
    // is one word, which reads the same from either side. The line of facts
    // is read with the pronouns in their place (harness.quotedAsWritten),
    // between the age and the account's own place, and the pill on its own
    // (harness.drawnAsWritten). "she / היא" is read from the left in both,
    // so dir="rtl" in place of "auto" on the pill fails as well. The box gets
    // back what it held, and the reads have an error slot of their own.
    const PRONOUNS = ['היא / she', 'she / היא'];
    const pronounsRead = [];
    let pronounsError = null;
    const pronounsWas = await page.inputValue('#input-pronouns');
    try {
      for (let i = 0; i < PRONOUNS.length; i += 1) {
        await page.fill('#input-pronouns', PRONOUNS[i]);
        const shown = await page.waitForFunction(function (want) {
          const facts = document.getElementById('hero-meta');
          const pill = Array.prototype.filter.call(document.querySelectorAll('#preview-meta .pill'), function (node) {
            return node.textContent === want.text;
          })[0];
          if (pill) pill.dataset.zcPronouns = want.tag;
          return !!pill && facts.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want.text) !== -1;
        }, { text: PRONOUNS[i], tag: String(i) }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        const from = i ? ' from the left' : ' from the right';
        pronounsRead.push({ label: 'facts' + from, drawn: shown ? await h.quotedAsWritten(page, '#hero-meta', PRONOUNS[i]) : null });
        pronounsRead.push({
          label: 'pill' + from,
          drawn: shown ? await h.drawnAsWritten(page, '#preview-meta [data-zc-pronouns="' + i + '"]', PRONOUNS[i]) : null
        });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      pronounsError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-pronouns', pronounsWas);
    }
    // The ones not drawn as written first, as above.
    const pronounsShown = pronounsRead.slice().sort(function (a, b) {
      return (headerAsWritten(a) ? 1 : 0) - (headerAsWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return (drawn.ok ? '' : 'NOT ') + one.label + ' ' + JSON.stringify(typeof drawn.read === 'string' ? drawn.read : drawn.read.join(' / '));
    });
    t.check('and the header\'s line of facts and the preview\'s pill draw the pronouns typed in their own direction: written right to left first, read from the right, and left to right first, from the left',
      !pronounsError && pronounsRead.length === 2 * PRONOUNS.length && pronounsRead.every(headerAsWritten),
      (pronounsError ? pronounsError + '; ' : '') + pronounsShown.join(', '));

    // And a name typed with controls in it that set a direction, which the
    // store takes out when it saves the name, or with a U+2029, U+000B or
    // U+001F, which it saves as a space (ZC.util.withoutDirectionControls).
    // The header's direction is on an inline <span>, and an inline isolate
    // ends at the first U+2069 in its text and at a paragraph's end: "נועה"
    // then U+2069 and " ל." read ". ל נועה" from the right, and so did "נועה"
    // then U+2029 and " ל.", at 390x844 and at 1280x800, where with
    // dir="auto" on the <p> both read as written. U+000B and U+001F separate
    // segments of a line, and each took the <p>'s left-to-right where it
    // stood: "נועה" then either and " ל." read "ל . נועה", typed, saved and
    // after a reload, at both sizes, where with dir="auto" on the <p> both
    // read as written. "נועה" then U+2066 and " ל." read "נועה . ל", and
    // "Maya" then U+2067 and " O." read "Maya . O" from the left, with
    // either. An embedding or an override does the same where the header
    // keeps it: on a copy whose header took out only the isolates, "נועה"
    // then U+202D or U+202A and " ל." read "נועה . ל", and "Maya" then U+202E
    // or U+202B and " O." read "Maya . O", at both sizes, so "נועה" with
    // U+202D and "Maya" with U+202E are typed as well. Each is read against
    // the name the store keeps (harness.drawnAsWritten), so a U+2069, U+2066,
    // U+2067, U+202D, U+202E or U+001F left in the header fails as well, in
    // a word that is not the one written; the reader takes a U+2029 or a
    // U+000B for a space, which only its order tells apart. The box gets back
    // what it held, and the reads have an error slot of their own.
    const CONTROLLED_NAMES = [
      ['U+2069', 'נועה\u2069 ל.', 'נועה ל.'],
      ['U+2029', 'נועה\u2029 ל.', 'נועה  ל.'],
      ['U+2066', 'נועה\u2066 ל.', 'נועה ל.'],
      ['U+2067', 'Maya\u2067 O.', 'Maya O.'],
      ['U+000B', 'נועה\u000B ל.', 'נועה  ל.'],
      ['U+001F', 'נועה\u001F ל.', 'נועה  ל.'],
      ['U+202D', 'נועה\u202D ל.', 'נועה ל.'],
      ['U+202E', 'Maya\u202E O.', 'Maya O.']
    ];
    // A control left in what is read, by its code point, which the runner's
    // line would draw as nothing, or as a space.
    const visible = function (text) {
      return String(text).replace(/[\u000B\u001F\u2029\u202A-\u202E\u2066-\u2069]/g, function (c) {
        return '<' + c.charCodeAt(0).toString(16).toUpperCase() + '>';
      });
    };
    const controlledRead = [];
    let controlledError = null;
    const controlledWas = await page.inputValue('#input-name');
    try {
      for (const name of CONTROLLED_NAMES) {
        await page.fill('#input-name', name[1]);
        const shown = await page.waitForFunction(function (want) {
          const text = document.getElementById('hero-name').textContent;
          return text === want.typed || text === want.kept;
        }, { typed: name[1], kept: name[2] }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        controlledRead.push({ label: name[0], drawn: shown ? await h.drawnAsWritten(page, '#hero-name', name[2]) : null });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      controlledError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-name', controlledWas);
    }
    // The ones not drawn as written first, as above.
    const controlledShown = controlledRead.slice().sort(function (a, b) {
      return (headerAsWritten(a) ? 1 : 0) - (headerAsWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return (drawn.ok ? '' : 'NOT ') + one.label + ' ' + JSON.stringify(visible(drawn.read.join(' / ')));
    });
    t.check('and the header draws a name typed with controls in it that set a direction, or with a character that ends a paragraph or a segment of a line, as the store keeps it, a Hebrew one read from the right and an English one from the left',
      !controlledError && controlledRead.length === CONTROLLED_NAMES.length && controlledRead.every(headerAsWritten),
      (controlledError ? controlledError + '; ' : '') + controlledShown.join(', '));

    // And the preview beside it, which drew the name and the pronouns as the
    // boxes hold them as well. Its name's <span> is a flex item of
    // .swipe-name, and so a block of its own, and the pronouns' pill holds
    // nothing else, so a U+2069, a U+2029, a U+000B or a U+001F moved nothing
    // there. A control that opens a direction of its own ran to the end of
    // what was typed: "נועה" then U+2066 and " ל." read "נועה . ל" from the
    // right, "Maya" then U+2067 and " O." read "Maya . O" from the left,
    // "היא" then U+2066 and " / she" read "היא she /" from the right, and
    // "she" then U+2067 and " / היא" read "she היא /" from the left, at
    // 390x844 and at 1280x800.
    // The names above are typed again, and these pronouns, and each is read
    // against what the store keeps (harness.drawnAsWritten), so a U+2069,
    // U+2066, U+2067, U+202D, U+202E or U+001F left in the preview fails here
    // too, as in the header, the U+2069 and the U+001F in a name drawn in
    // order included. The boxes get back what they held, and the reads have
    // an error slot of their own.
    const CONTROLLED_PRONOUNS = [
      ['pill U+2066', 'היא\u2066 / she', 'היא / she'],
      ['pill U+2067', 'she\u2067 / היא', 'she / היא']
    ];
    const previewRead = [];
    let previewError = null;
    const previewWas = { name: await page.inputValue('#input-name'), pronouns: await page.inputValue('#input-pronouns') };
    try {
      for (const name of CONTROLLED_NAMES) {
        await page.fill('#input-name', name[1]);
        const shown = await page.waitForFunction(function (want) {
          const text = document.getElementById('preview-name').textContent;
          return text === want.typed || text === want.kept;
        }, { typed: name[1], kept: name[2] }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        previewRead.push({ label: name[0], drawn: shown ? await h.drawnAsWritten(page, '#preview-name', name[2]) : null });
      }
      for (let i = 0; i < CONTROLLED_PRONOUNS.length; i += 1) {
        const pronouns = CONTROLLED_PRONOUNS[i];
        await page.fill('#input-pronouns', pronouns[1]);
        const shown = await page.waitForFunction(function (want) {
          const pill = Array.prototype.filter.call(document.querySelectorAll('#preview-meta .pill'), function (node) {
            return node.textContent === want.typed || node.textContent === want.kept;
          })[0];
          if (pill) pill.dataset.zcControlled = want.tag;
          return !!pill;
        }, { typed: pronouns[1], kept: pronouns[2], tag: String(i) }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        previewRead.push({
          label: pronouns[0],
          drawn: shown ? await h.drawnAsWritten(page, '#preview-meta [data-zc-controlled="' + i + '"]', pronouns[2]) : null
        });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      previewError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-name', previewWas.name);
      await page.fill('#input-pronouns', previewWas.pronouns);
    }
    // The ones not drawn as written first, as above.
    const previewShown = previewRead.slice().sort(function (a, b) {
      return (headerAsWritten(a) ? 1 : 0) - (headerAsWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return (drawn.ok ? '' : 'NOT ') + one.label + ' ' + JSON.stringify(visible(drawn.read.join(' / ')));
    });
    t.check('and the preview draws a name and pronouns typed with controls in them that set a direction, or with a character that ends a paragraph or a segment of a line, as the store keeps them, each read from the side its first letter starts it on',
      !previewError && previewRead.length === CONTROLLED_NAMES.length + CONTROLLED_PRONOUNS.length && previewRead.every(headerAsWritten),
      (previewError ? previewError + '; ' : '') + previewShown.join(', '));

    // And pronouns, or a place, that are nothing but controls, which the
    // store keeps empty, or as a space. Tested as the box held them, pronouns
    // typed as U+2069 alone left an empty quote between two dots in the
    // header's line of facts, "31 years old ·  · Portland, OR", and U+001F
    // alone a quote holding a space, typed and after Save, until a reload, at
    // 390x844 and at 1280x800. A place typed as U+2069 alone left the same at
    // the end of the line, and a pill in the preview holding "📍" and an empty
    // quote; the pronouns' pill was already left out. Each is typed in turn,
    // and the line is read once the box's old value has left it: no part of
    // it between the dots, nor any pill in the preview, may hold nothing but
    // controls, white space and the pin. The boxes get back what they held,
    // and the reads have an error slot of their own.
    const NOTHING_BUT_CONTROLS = [
      ['pronouns U+2069', '#input-pronouns', '\u2069'],
      ['pronouns U+001F', '#input-pronouns', '\u001F'],
      ['place U+2069', '#input-location', '\u2069']
    ];
    const emptyRead = [];
    let emptyError = null;
    const emptyWas = { pronouns: await page.inputValue('#input-pronouns'), location: await page.inputValue('#input-location') };
    try {
      for (const one of NOTHING_BUT_CONTROLS) {
        const was = await page.inputValue(one[1]);
        await page.fill(one[1], one[2]);
        const drawn = await page.waitForFunction(function (old) {
          return document.getElementById('hero-meta').textContent.replace(/[\u2066-\u2069]/g, '').indexOf(old) === -1;
        }, was.trim(), { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        emptyRead.push(Object.assign({ label: one[0], drawn: drawn }, await page.evaluate(function () {
          const blank = function (text) { return !text.replace(/[\u0000-\u001F\u202A-\u202E\u2066-\u2069]/g, '').replace('📍', '').trim(); };
          const facts = document.getElementById('hero-meta').textContent;
          return {
            facts: facts.replace(/[\u0000-\u001F\u202A-\u202E\u2066-\u2069]/g, ''),
            emptyFacts: facts.split(' · ').filter(blank).length,
            emptyPills: Array.prototype.filter.call(document.querySelectorAll('#preview-meta .pill'), function (pill) {
              return blank(pill.textContent);
            }).length
          };
        })));
        await page.fill(one[1], was);
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      emptyError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-pronouns', emptyWas.pronouns);
      await page.fill('#input-location', emptyWas.location);
    }
    const emptyLeftOut = function (one) { return one.drawn && one.emptyFacts === 0 && one.emptyPills === 0; };
    t.check('and the header\'s line of facts and the preview leave out pronouns and a place typed as nothing but controls: no empty place between the dots, and no pill',
      !emptyError && emptyRead.length === NOTHING_BUT_CONTROLS.length && emptyRead.every(emptyLeftOut),
      (emptyError ? emptyError + '; ' : '') + emptyRead.map(function (one) {
        if (!one.drawn) return one.label + ' not drawn';
        return (emptyLeftOut(one) ? '' : 'NOT ') + one.label + ' ' + JSON.stringify(one.facts) +
          (one.emptyPills ? ', ' + one.emptyPills + ' empty pill' : '');
      }).join(', '));

    // And a name, pronouns or a place typed as what shows nothing
    // (ZC.util.visibleText): the marks, which the store keeps, or other
    // characters drawn as nothing. Typed as two U+200F, the name was drawn
    // as nothing in the header and in the preview, where an empty box draws
    // "Your profile" and "Your name", at 390x844 and at 1280x800. Pronouns
    // typed as U+200F alone left an empty quote between two dots in the
    // header's line of facts, "31 years old ·  · Portland, OR", and a pill
    // 26px wide in the preview holding the mark; a place typed so left the
    // same at the end of the line, and a pill holding "📍" and an empty quote.
    // The completeness meter counted the name and the pronouns as filled in:
    // "90% complete" and "Next: add a photo link." with the name typed as
    // two U+200F. Each is typed in turn, and read once the box's old value
    // has left the header's line for it: the name has to be "Your profile"
    // and "Your name", no part of the line between the dots, nor any pill in
    // the preview, may hold nothing to see, and the meter's next step has to
    // name the name or the pronouns typed so. The boxes get back what they
    // held, and the reads have an error slot of their own.
    const NOTHING_TO_SEE = [
      ['name two U+200F', '#input-name', '\u200F\u200F', 'a display name'],
      ['name two U+200B', '#input-name', '\u200B\u200B', 'a display name'],
      ['pronouns U+200F', '#input-pronouns', '\u200F', 'your pronouns'],
      ['place U+200F', '#input-location', '\u200F', null]
    ];
    const unseenRead = [];
    let unseenError = null;
    const unseenWas = {
      name: await page.inputValue('#input-name'),
      pronouns: await page.inputValue('#input-pronouns'),
      location: await page.inputValue('#input-location')
    };
    try {
      for (const one of NOTHING_TO_SEE) {
        const was = await page.inputValue(one[1]);
        await page.fill(one[1], one[2]);
        // The name's own line no longer the old name, or the line of facts
        // without the old pronouns or place in it.
        const drawn = await page.waitForFunction(function (want) {
          if (want.name) return document.getElementById('hero-name').textContent !== want.old;
          return document.getElementById('hero-meta').textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want.old) === -1;
        }, { name: one[1] === '#input-name', old: was.trim() }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        unseenRead.push(Object.assign({ label: one[0], name: one[1] === '#input-name', meter: one[3], drawn: drawn }, await page.evaluate(function () {
          // Nothing to see: what is left without controls, marks, zero-width
          // characters, white space and the pin.
          const blank = function (text) {
            return !text.replace(/[\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '').replace('📍', '').trim();
          };
          const facts = document.getElementById('hero-meta').textContent;
          return {
            hero: document.getElementById('hero-name').textContent,
            preview: document.getElementById('preview-name').textContent,
            facts: facts.replace(/[\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ''),
            emptyFacts: facts.split(' · ').filter(blank).length,
            emptyPills: Array.prototype.filter.call(document.querySelectorAll('#preview-meta .pill'), function (pill) {
              return blank(pill.textContent);
            }).length,
            hint: document.getElementById('completeness-hint').textContent
          };
        })));
        await page.fill(one[1], was);
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      unseenError = String(err && err.message || err).split('\n')[0];
    } finally {
      await page.fill('#input-name', unseenWas.name);
      await page.fill('#input-pronouns', unseenWas.pronouns);
      await page.fill('#input-location', unseenWas.location);
    }
    // A name has to be the empty box's, nothing may be left empty, and the
    // meter's next step has to name what was typed so.
    const unseenMetered = function (one) {
      return !one.meter || (/^Next: add /.test(one.hint) && one.hint.indexOf(one.meter) !== -1);
    };
    const unseenLeftOut = function (one) {
      return one.drawn && (!one.name || (one.hero === 'Your profile' && one.preview === 'Your name')) &&
        one.emptyFacts === 0 && one.emptyPills === 0 && unseenMetered(one);
    };
    // A mark or a zero-width space a failure shows, by its code point.
    const unseenShown = function (text) {
      return JSON.stringify(String(text).replace(/[\u200B-\u200F]/g, function (ch) {
        return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase() + '>';
      }));
    };
    t.check('and the header, the preview and the completeness meter take a name, pronouns or a place typed as what shows nothing for none: "Your profile" and "Your name", no empty place between the dots, no pill, and the name or the pronouns still to add',
      !unseenError && unseenRead.length === NOTHING_TO_SEE.length && unseenRead.every(unseenLeftOut),
      // The ones not taken for none first: the runner shows 160 characters.
      (unseenError ? unseenError + '; ' : '') + unseenRead.slice().sort(function (a, b) {
        return (unseenLeftOut(a) ? 1 : 0) - (unseenLeftOut(b) ? 1 : 0);
      }).map(function (one) {
        if (!one.drawn) return one.label + ' not drawn';
        return (unseenLeftOut(one) ? '' : 'NOT ') + one.label + ' ' +
          (one.name ? unseenShown(one.hero) + ' / ' + unseenShown(one.preview) : JSON.stringify(one.facts)) +
          (one.emptyPills ? ', ' + one.emptyPills + ' empty pill' : '') +
          (unseenMetered(one) ? '' : ', meter ' + JSON.stringify(one.hint));
      }).join(', '));

    // The name is typed in two more boxes, the sign-up form's and Settings',
    // and both kept the page's left-to-right while they held "נועה ל.", at
    // 390x844 and at 1280x800. Each box's computed direction is read, as the
    // editor's are above: right to left with Hebrew typed in it, and left to
    // right with English. In a session of its own, signed out for the sign-up
    // form and then signed in to the demo for Settings, where nothing is
    // saved.
    const nameBoxes = [];
    let nameBoxError = null;
    const nameBoxSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = nameBoxSession.page;
      const nameBox = async function (label) {
        await p.fill('#input-name', RTL_NAME);
        const hebrew = await p.$eval('#input-name', function (node) { return getComputedStyle(node).direction; });
        await p.fill('#input-name', LTR_NAME);
        nameBoxes.push({
          box: label,
          hebrew: hebrew,
          english: await p.$eval('#input-name', function (node) { return getComputedStyle(node).direction; })
        });
      };
      await p.goto(ctx.base + '/auth.html?mode=signup', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#input-name:not([disabled])', { timeout: 5000 });
      await nameBox('sign-up');
      await h.signIn(p, ctx.base);
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(function () { return document.getElementById('input-name').value !== ''; }, null, { timeout: 5000 });
      await nameBox('Settings');
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      nameBoxError = String(err && err.message || err).split('\n')[0];
    } finally {
      await nameBoxSession.context.close();
    }
    t.check('and the boxes for the name in the sign-up form and in Settings take the direction of what is typed in them: right to left with Hebrew, left to right with English',
      !nameBoxError && nameBoxes.length === 2 &&
        nameBoxes.every(function (read) { return read.hebrew === 'rtl' && read.english === 'ltr'; }) &&
        nameBoxSession.errors.length === 0,
      (nameBoxError ? nameBoxError + '; ' : '') + (nameBoxSession.errors.length ? nameBoxSession.errors[0] + '; ' : '') +
        'with Hebrew, then English: ' + nameBoxes.map(function (read) { return read.box + ' ' + read.hebrew + ', ' + read.english; }).join('; '));

    // The least a name may be is counted on what of it can be seen
    // (ZC.util.visibleText), in each of the three forms that take one. Each
    // counted what was typed: a name of U+2069 and U+202E, two characters,
    // made an account in the sign-up form, and Settings and the profile
    // editor saved it, "Saved." with "Display name updated." and "Saved just
    // now.", and the store kept it empty, as it keeps a name without the
    // controls that set a direction; two U+200F were saved as typed, and
    // drawn as nothing wherever the name is shown; at 390x844 and at
    // 1280x800. So, in a session of its own, each of the two is typed into
    // the sign-up form, signed out, with an address and a password it takes,
    // and then, signed in to the demo, into Settings and the profile editor,
    // and saved. Each form has to put its own error under the name's box and
    // go no further: no account made, the page still the form, and the name
    // stored before the save still stored. The profile editor's saves are
    // measured against the name stored once Settings' are done, so that a
    // name Settings let through is not laid at the editor's door: measured
    // against the name stored before Settings, with Settings alone counting
    // what was typed, each of the editor's rows read "and stored it" though
    // the editor had refused the name.
    const SHOW_NOTHING = [['U+2069 U+202E', '\u2069\u202E'], ['two U+200F', '\u200F\u200F']];
    const minRead = [];
    // What the sign-up form says under the name's box once the box is left,
    // for "Jo" and then for the name (see the check after this one).
    const leftRead = [];
    let minError = null;
    const minSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = minSession.page;
      // The error under the name's box once the form has answered, or ''
      // when none came. A sign-up that went through leaves for the profile
      // page while this asks, and the page it leaves for may not have the
      // box yet.
      const nameError = function () {
        return p.waitForFunction(function () {
          const under = document.getElementById('error-name');
          return (under && under.textContent.trim()) || null;
        }, null, { timeout: 3000 }).then(function (handle) { return handle.jsonValue(); }, function () { return ''; });
      };
      for (let i = 0; i < SHOW_NOTHING.length; i += 1) {
        await p.goto(ctx.base + '/auth.html?mode=signup', { waitUntil: 'domcontentloaded' });
        const form = await p.waitForSelector('#auth-form #input-name:not([disabled])', { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        if (!form) {
          minRead.push({ form: 'sign-up', label: SHOW_NOTHING[i][0], error: '', went: 'no sign-up form, at ' + new URL(p.url()).pathname });
          leftRead.push({ label: SHOW_NOTHING[i][0], control: '', said: '' });
          continue;
        }
        const email = 'nobody' + i + '@example.com';
        // Filling the address's box moves the focus there, which leaves the
        // name's.
        const leftWith = async function (name) {
          await p.fill('#input-name', name);
          await p.fill('#input-email', email);
          return ((await p.textContent('#error-name')) || '').trim();
        };
        const control = await leftWith('Jo');
        leftRead.push({ label: SHOW_NOTHING[i][0], control: control, said: await leftWith(SHOW_NOTHING[i][1]) });
        await p.fill('#input-password', 'long enough to pass');
        await p.click('#submit-btn');
        const error = await nameError();
        const went = await p.evaluate(function (address) {
          const made = Object.keys(JSON.parse(localStorage.getItem('zc.demo.credentials') || '{}')).indexOf(address) !== -1;
          return made ? 'an account was made' : (/\/auth(\.html)?$/.test(location.pathname) ? '' : 'left for ' + location.pathname);
        }, email);
        minRead.push({ form: 'sign-up', label: SHOW_NOTHING[i][0], error: error, went: went });
        // A sign-up that went through leaves the page signed in, and the
        // sign-up page then sends it on before the next name can be typed:
        // the demo's session is dropped, so that each name meets the form.
        if (went) await p.evaluate(function () { localStorage.removeItem('zc.demo.session'); });
      }
      await h.signIn(p, ctx.base);
      const storedName = function () {
        return p.evaluate(function () {
          return JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users))[window.ZC.auth.current.uid].displayName;
        });
      };
      const before = await storedName();
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(function () { return document.getElementById('input-name').value !== ''; }, null, { timeout: 5000 });
      for (const name of SHOW_NOTHING) {
        await p.fill('#input-name', name[1]);
        await p.click('#save-account');
        const error = await nameError();
        const said = (await p.textContent('#account-status')).trim();
        const stored = await storedName();
        minRead.push({ form: 'Settings', label: name[0], error: error, went: (said ? 'said ' + JSON.stringify(said) : '') + (stored === before ? '' : ' and stored it') });
      }
      const beforeProfile = await storedName();
      await p.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#profile-main:not(.hidden)', { timeout: 5000 });
      for (const name of SHOW_NOTHING) {
        await p.fill('#input-name', name[1]);
        await p.click('#save-btn');
        const error = await nameError();
        await p.waitForFunction(function () {
          return !document.getElementById('save-btn').hasAttribute('aria-busy');
        }, null, { timeout: 5000 });
        const said = (await p.textContent('#save-status')).trim();
        const stored = await storedName();
        minRead.push({ form: 'profile', label: name[0], error: error, went: (/^Saved/.test(said) ? 'said ' + JSON.stringify(said) : '') + (stored === beforeProfile ? '' : ' and stored it') });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      minError = String(err && err.message || err).split('\n')[0];
    } finally {
      await minSession.context.close();
    }
    const refused = function (one) { return !!one.error && !one.went; };
    t.check('and a name that shows nothing, U+2069 and U+202E or two U+200F, is refused under its box by the sign-up form, Settings and the profile editor, which make no account and save nothing',
      !minError && minRead.length === 3 * SHOW_NOTHING.length && minRead.every(refused) && minSession.errors.length === 0,
      (minError ? minError + '; ' : '') + (minSession.errors.length ? minSession.errors[0] + '; ' : '') +
        minRead.slice().sort(function (a, b) { return (refused(a) ? 1 : 0) - (refused(b) ? 1 : 0); }).map(function (one) {
          return (refused(one) ? '' : 'NOT ') + one.form + ' ' + one.label + ': ' + (one.error ? JSON.stringify(one.error) : 'no error') +
            (one.went ? ', ' + one.went.trim() : '');
        }).join('; '));

    // And the sign-up form says so as soon as the name's box is left, before
    // anything is submitted (the box's blur listener in js/auth.js). On
    // 33d0c6d that listener counted what was typed and said nothing under
    // the box for either name, at 390x844 and at 1280x800; 7c85c01 made it
    // count what shows with no check of its own, and with it counting what
    // was typed again, node --test and this spec at 390x844 still passed,
    // since the check above reads the error the submit puts there. So, in
    // the sign-up form above, before each name is submitted, "Jo" is typed
    // and the box left for the address's, which has to put nothing under
    // it, and then the name, which has to put "Use at least 2 characters."
    // there.
    const flagged = function (one) { return one.control === '' && one.said === 'Use at least 2 characters.'; };
    t.check('and the sign-up form says "Use at least 2 characters." under the name\'s box as soon as the box is left with a name that shows nothing, and nothing with "Jo"',
      leftRead.length === SHOW_NOTHING.length && leftRead.every(flagged) && minSession.errors.length === 0,
      (minError && leftRead.length < SHOW_NOTHING.length ? minError + '; ' : '') + (minSession.errors.length ? minSession.errors[0] + '; ' : '') +
        leftRead.map(function (one) {
          return (flagged(one) ? '' : 'NOT ') + one.label + ': ' + (one.said ? JSON.stringify(one.said) : 'nothing') +
            ', "Jo": ' + (one.control ? JSON.stringify(one.control) : 'nothing');
        }).join('; '));

    await page.fill('#input-bio', loaded.bio + MARKER);
    await page.click('#save-btn');
    // Anchored, because the edited form reads "Unsaved changes." and /saved/i
    // matched that too: the wait was over before the save had done anything,
    // and the check after it was `true`. Bounded, so a save that never reports
    // success is reported by this check rather than as a timeout.
    const saved = await page.waitForFunction(function () {
      return /^Saved/.test(document.getElementById('save-status').textContent.trim());
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    t.check('saving the profile reports success', saved, (await page.textContent('#save-status')).trim());

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const reloadedBio = await page.inputValue('#input-bio');
    t.check('the edit survives a reload', reloadedBio.indexOf(MARKER) !== -1);

    /* ---- a rename made in Settings survives a profile save from an older tab ---- */

    // The display name is edited in two places, Settings and this editor. The
    // editor used to send every field it had loaded on every save, so with the
    // profile open in one tab and a rename saved from Settings in another, the
    // next profile save of anything at all — a bio edit — wrote the old name
    // back. Both tabs then said saved, and the rename was gone.
    const renamed = 'Renamed In Another Tab';
    await renameInSettings(renamed);
    const nameBeforeSave = await page.inputValue('#input-name');
    await page.fill('#input-bio', (await page.inputValue('#input-bio')) + ' Saved from the older tab.');
    await page.click('#save-btn');
    // Bounded, so a save that never lands is reported by the checks below.
    await page.waitForFunction(function () {
      return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
        /^Saved/.test(document.getElementById('save-status').textContent.trim());
    }, null, { timeout: 5000 }).catch(function () {});
    const afterOlderSave = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        stored: doc.displayName,
        bioSaved: doc.profile.bio.indexOf('Saved from the older tab.') !== -1,
        box: document.getElementById('input-name').value,
        status: document.getElementById('save-status').textContent.trim(),
        discardEnabled: !document.getElementById('discard-btn').disabled
      };
    });
    // The name box still holding the old name is what makes this a test: a tab
    // that had somehow picked the rename up would pass without the fix.
    t.check('a profile save from a tab opened before a rename in Settings keeps the new name',
      nameBeforeSave !== renamed && afterOlderSave.bioSaved && afterOlderSave.stored === renamed,
      'box before ' + JSON.stringify(nameBeforeSave) + ', ' + JSON.stringify(afterOlderSave));
    // "Saved just now." beside a name box that is not what is stored would be
    // the same untruth the other way round. And measured: a save that takes the
    // stored name as its baseline without putting it in the box leaves the page
    // saying "Unsaved changes." about a form nobody has touched.
    t.check('and the editor takes up the new name, so "Saved just now." is true of the whole form',
      afterOlderSave.box === renamed && afterOlderSave.status === 'Saved just now.' &&
      !afterOlderSave.discardEnabled, JSON.stringify(afterOlderSave));

    /* ---- taking up a rename leaves alone what is being typed meanwhile ---- */

    // That save takes the new name into the form when it comes back. It used
    // to do so by repainting every control and clearing every error, and only
    // the Save button is disabled while a save is out, so whatever the person
    // did in the meantime went with it: a date typed halfway was emptied, and
    // the error under a refused photo link vanished with the link still in its
    // box. The store is held here so that both happen while the save is out,
    // and the check says so if it was not held. The name has to be taken up
    // for this to test anything: a save that moves nothing repaints nothing.
    const renamedAgain = 'Renamed Again Elsewhere';
    const refusedLink = 'http://not-https.example/x.png';
    await renameInSettings(renamedAgain);
    await page.evaluate(function () {
      const store = window.ZC.store;
      const real = store.updateUser;
      const gate = new Promise(function (resolve) { window.__e2eReleaseSave = resolve; });
      store.updateUser = function () {
        const args = arguments;
        store.updateUser = real;
        window.__e2eSaveHeld = true;
        return gate.then(function () { return real.apply(store, args); });
      };
    });
    await page.fill('#input-bio', (await page.inputValue('#input-bio')) + ' Saved while a date was half typed.');
    await page.click('#save-btn');
    await page.waitForFunction(function () { return window.__e2eSaveHeld === true; });
    await page.fill('#input-photo', refusedLink);
    await page.click('#btn-add-photo');
    await page.fill('#input-birthdate', '');
    await page.click('#input-birthdate');
    await page.keyboard.type('1');
    const duringSave = await page.evaluate(function () {
      return {
        held: document.getElementById('save-btn').hasAttribute('aria-busy'),
        photoError: document.getElementById('error-photo').textContent.trim(),
        halfTyped: document.getElementById('input-birthdate').validity.badInput
      };
    });
    await page.evaluate(function () { window.__e2eReleaseSave(); });
    await page.waitForFunction(function () {
      return !document.getElementById('save-btn').hasAttribute('aria-busy');
    });
    const afterTakeUp = await page.evaluate(function () {
      return {
        name: document.getElementById('input-name').value,
        photoError: document.getElementById('error-photo').textContent.trim(),
        photoBox: document.getElementById('input-photo').value,
        halfTyped: document.getElementById('input-birthdate').validity.badInput
      };
    });
    t.check('a save that takes up a rename leaves a date typed halfway and a photo error where they were',
      duringSave.held && duringSave.photoError !== '' && duringSave.halfTyped &&
        afterTakeUp.name === renamedAgain && afterTakeUp.halfTyped &&
        afterTakeUp.photoError === duringSave.photoError && afterTakeUp.photoBox === refusedLink,
      (duringSave.held ? '' : 'the save was not held, so this tested nothing — ') +
        JSON.stringify({ afterTakeUp: afterTakeUp, duringSave: duringSave }));
    // Back to the stored document for what follows: Discard repaints it, and
    // the photo box is the one control it leaves alone.
    await page.click('#discard-btn');
    await h.clickModalAction(page, 'Discard');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    await page.fill('#input-photo', '');

    /* ---- a birthdate corrected in one tab survives an older tab's save ---- */

    // Only the save that completes a profile sends the birthdate unasked. A fix
    // for the profile rebuilt with no birthdate first sent it on every save,
    // and then a profile tab opened before a correction made in another put
    // its own birthdate back on its next save of anything at all. "Saved just
    // now." is already showing from earlier saves, so a save is waited out by
    // the button dropping `aria-busy`, and what counts is read from the store.
    const savedProfile = async function (tab) {
      await tab.click('#save-btn');
      await tab.waitForFunction(function () {
        return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
          /^Saved/.test(document.getElementById('save-status').textContent.trim());
      }, null, { timeout: 10000 });
    };
    const storedProfile = function () {
      return page.evaluate(async function () {
        const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
        return { birthdate: doc.profile.birthdate, bio: doc.profile.bio };
      });
    };
    const olderTab = ctx.session.watch(await ctx.session.context.newPage());
    try {
      await olderTab.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
      await olderTab.waitForSelector('#profile-main:not(.hidden)');
      const bornBefore = await page.inputValue('#input-birthdate');
      const corrected = bornBefore === '1990-04-03' ? '1991-05-06' : '1990-04-03';
      await page.fill('#input-birthdate', corrected);
      await savedProfile(page);
      const olderBio = await olderTab.inputValue('#input-bio');
      await olderTab.fill('#input-bio', olderBio + ' Saved from the older tab.');
      await savedProfile(olderTab);
      const afterOlder = await storedProfile();
      t.check('a birthdate corrected in one tab survives a save of something else from a tab opened before it',
        afterOlder.birthdate === corrected && /Saved from the older tab\.$/.test(afterOlder.bio),
        JSON.stringify({ before: bornBefore, corrected: corrected, stored: afterOlder }));
      // Both put back for what follows: the bio from the older tab, then the
      // birthdate from a fresh load of this one.
      await olderTab.fill('#input-bio', olderBio);
      await savedProfile(olderTab);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#profile-main:not(.hidden)');
      await page.fill('#input-birthdate', bornBefore);
      await savedProfile(page);
    } finally {
      await olderTab.close();
    }

    /* ---- a birthdate typed with a two-digit year ---- */

    // Typed as month, day and a two-digit year, the way a date is written by
    // hand, the box holds year 00YY, not 20YY (0007, not 2007, in 2026). The
    // browser flags that as under the box's min, and this form is novalidate.
    // The Date constructor reads a year from 0 to 99 as 1900 to 1999, so the
    // page took it for 19YY: "119 years old" on the card, inside the
    // 18-to-120 check, saved and published. No age range anyone can set
    // reaches 119, so the deck emptied and the account left everyone else's.
    // The year is that of someone 19 this year, which read as 19xx is 119 in
    // every year of this century. The keys fill the box's fields in the order
    // the browser lays them out, and month and day are both 01, so either
    // order of those two takes them, but the year has to come last, as it
    // does in the en-US layout the browser has here. The headless shell lays
    // the box out in its own language, which it takes from LANG and LANGUAGE
    // in the environment the run starts it in, not from --lang or a context's
    // locale (measured with Chromium 158): started with them set to Japanese,
    // Swedish or Chinese, it puts the year first, the first four keys fill
    // the year (0101-07-19), the box holds no two-digit year, and the check
    // below fails saying it tested nothing. German, day first, takes the keys
    // as en-US does.
    const shortYear = String((new Date().getFullYear() - 19) % 100).padStart(2, '0');
    const storedBeforeShort = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return { birthdate: doc.profile.birthdate, age: doc.profile.age };
    });
    await page.focus('#input-birthdate');
    for (const key of ('0101' + shortYear).split('')) await page.keyboard.press(key);
    await page.click('#save-btn');
    // A save the form lets through marks the button busy before its first
    // await, so this waits that save out; a refused one is never busy.
    await page.waitForFunction(function () {
      return !document.getElementById('save-btn').hasAttribute('aria-busy');
    }, null, { timeout: 5000 }).catch(function () {});
    const typedShort = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        box: document.getElementById('input-birthdate').value,
        error: document.getElementById('error-birthdate').textContent.trim(),
        status: document.getElementById('save-status').textContent.trim(),
        stored: { birthdate: doc.profile.birthdate, age: doc.profile.age },
        heroMeta: document.getElementById('hero-meta').textContent.trim(),
        previewAge: document.getElementById('preview-age').textContent.trim()
      };
    });
    const tookShortYear = typedShort.box === '00' + shortYear + '-01-01';
    t.check('a birthdate typed with a two-digit year is refused with the message to check the year, and nothing is stored',
      tookShortYear && typedShort.error === 'Please check that year — it puts you over 120.' &&
        typedShort.stored.birthdate === storedBeforeShort.birthdate && typedShort.stored.age === storedBeforeShort.age,
      (tookShortYear ? '' : 'the box did not take a two-digit year, so this tested nothing — ') +
        JSON.stringify({ before: storedBeforeShort, after: typedShort }));
    t.check('and the header and the card being edited show no age for it, where they read it as 119',
      tookShortYear && !/years old/.test(typedShort.heroMeta) && typedShort.previewAge === '',
      JSON.stringify({ box: typedShort.box, heroMeta: typedShort.heroMeta, previewAge: typedShort.previewAge }));
    // The stored date back in the box, and saved back if the short one was
    // stored: at 119 the deck is empty, and what follows needs a card in it.
    await page.fill('#input-birthdate', storedBeforeShort.birthdate);
    if (typedShort.stored.birthdate !== storedBeforeShort.birthdate) await savedProfile(page);

    /* ---- a birthdate stored with a two-digit year ---- */

    // Before this page refused a year typed short it saved one, and an account
    // saved that way still has it: this account's own birthdate with its year
    // cut to two digits, which is what the page stored when that was typed.
    // Every save from the editor is refused over it, a bio included, and
    // nothing on screen said so until a save was refused. The store reads it as
    // the page did (1900 to 1999), so the age stays what it was.
    const savedShort = /^19\d\d-/.test(storedBeforeShort.birthdate)
      ? '00' + storedBeforeShort.birthdate.slice(2)
      : null;
    if (savedShort) {
      await page.evaluate(async function (birthdate) {
        await window.ZC.store.updateUser(window.ZC.auth.current.uid, { profile: { birthdate: birthdate } });
      }, savedShort);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const editorOnShort = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        box: document.getElementById('input-birthdate').value,
        error: document.getElementById('error-birthdate').textContent.trim(),
        invalid: document.getElementById('input-birthdate').getAttribute('aria-invalid'),
        status: document.getElementById('save-status').textContent.trim(),
        stored: { birthdate: doc.profile.birthdate, age: doc.profile.age }
      };
    });
    t.check('a birthdate stored with a two-digit year is flagged under its box as soon as the editor opens, before any save',
      !!savedShort && editorOnShort.box === savedShort &&
        editorOnShort.error === 'Please check that year — it puts you over 120.' && editorOnShort.invalid === 'true' &&
        editorOnShort.status === 'Everything here is saved.' && editorOnShort.stored.age === storedBeforeShort.age,
      (savedShort ? '' : 'the stored birthdate is not in the 1900s, so this tested nothing — ') +
        JSON.stringify({ before: storedBeforeShort, editor: editorOnShort }));
    // Typed in full, the flag goes, and the save stores the year in full.
    await page.fill('#input-birthdate', storedBeforeShort.birthdate);
    const errorOnceTyped = (await page.textContent('#error-birthdate')).trim();
    await savedProfile(page);
    const correctedShort = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        error: document.getElementById('error-birthdate').textContent.trim(),
        stored: { birthdate: doc.profile.birthdate, age: doc.profile.age }
      };
    });
    t.check('and typing the year in full takes the flag away, and the save stores that year at its age',
      errorOnceTyped === '' && correctedShort.error === '' &&
        correctedShort.stored.birthdate === storedBeforeShort.birthdate && correctedShort.stored.age === storedBeforeShort.age,
      JSON.stringify({ errorOnceTyped: errorOnceTyped, after: correctedShort }));

    /* ---- what Back brings back is what is stored, and what Save writes ---- */

    // After Back, Chromium puts the form's controls back the way they were left
    // (all but those marked autocomplete=off), and fires no input event. In
    // demo mode the editor had painted from the stored document by then, so
    // the boxes showed the abandoned edit while the editor still held the
    // stored text: "Everything here is saved.", Discard off, and a Save that
    // wrote the stored text and said "Saved just now." over the one on screen.
    //
    // When it puts them back depends on when the page's scripts run. With
    // them in the HTML, it was after the `load` event and before `pageshow`;
    // with loader.js running them after DOMContentLoaded (docs/ARCHITECTURE.md
    // §2), it is before the first of them has run, and the editor paints over
    // what came back. So the check records, for each control, what it held
    // when a page script first wrote its value and what it held at
    // `pageshow`, before any page script's own listener runs, and tells from
    // those that the browser restored something: without that, a browser
    // that restores nothing passes it. Writes go through the value setter,
    // which the browser's own restore does not.
    await page.addInitScript(function () {
      const firstWritten = {};
      [window.HTMLInputElement.prototype, window.HTMLTextAreaElement.prototype].forEach(function (proto) {
        const own = Object.getOwnPropertyDescriptor(proto, 'value');
        Object.defineProperty(proto, 'value', {
          configurable: true,
          enumerable: own.enumerable,
          get: own.get,
          set: function (to) {
            if (this.id && !Object.prototype.hasOwnProperty.call(firstWritten, this.id)) firstWritten[this.id] = own.get.call(this);
            own.set.call(this, to);
          }
        });
      });
      window.addEventListener('pageshow', function () {
        const seen = function (name) {
          const node = document.getElementById(name);
          return [firstWritten[name], node ? node.value : null].filter(function (value) { return typeof value === 'string'; });
        };
        window.__e2eAtPageshow = { bio: seen('input-bio'), ageMin: seen('age-min'), distance: seen('distance') };
      });
    });
    const leftBehind = ' Typed, then left behind.';
    const bioBeforeLeaving = await page.inputValue('#input-bio');
    await page.fill('#input-bio', bioBeforeLeaving + leftBehind);
    // A real link, the way a person leaves; the session accepts "Leave site?".
    await Promise.all([
      page.waitForURL(h.pageUrl('dashboard')),
      page.locator('a[href*="dashboard"]:visible').first().click()
    ]);
    await page.waitForSelector('#deck-stack .swipe-card');
    await page.goBack();
    await page.waitForFunction(function () {
      return !!window.__e2eAtPageshow &&
        !document.getElementById('profile-main').classList.contains('hidden');
    });
    const afterBack = await page.evaluate(async function (mark) {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      const box = document.getElementById('input-bio').value;
      return {
        restored: window.__e2eAtPageshow.bio.some(function (value) { return value.indexOf(mark) !== -1; }),
        boxHasEdit: box.indexOf(mark) !== -1,
        boxIsStored: box.trim() === doc.profile.bio,
        countAgrees: document.getElementById('bio-count').textContent === box.length + ' / 500',
        status: document.getElementById('save-status').textContent.trim(),
        discardEnabled: !document.getElementById('discard-btn').disabled
      };
    }, leftBehind);
    // Either answer is honest: the box shows what is stored and the page says
    // saved, or it shows something else and the page says unsaved.
    t.check('after Back, the bio box, its counter and the save line agree with one another',
      afterBack.restored && afterBack.countAgrees &&
      afterBack.boxIsStored === !/unsaved/i.test(afterBack.status) &&
      afterBack.boxIsStored === !afterBack.discardEnabled,
      (afterBack.restored ? '' : 'the browser restored nothing, so this tested nothing — ') +
      JSON.stringify(afterBack));
    await page.click('#save-btn');
    // Bounded, so a save that never lands is reported by the check below.
    await page.waitForFunction(function () {
      return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
        /^Saved/.test(document.getElementById('save-status').textContent.trim());
    }, null, { timeout: 5000 }).catch(function () {});
    const savedAfterBack = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        box: document.getElementById('input-bio').value.trim(),
        stored: doc.profile.bio,
        status: document.getElementById('save-status').textContent.trim()
      };
    });
    t.check('and Save after Back stores exactly what the box shows',
      savedAfterBack.status === 'Saved just now.' && savedAfterBack.stored === savedAfterBack.box,
      'status ' + JSON.stringify(savedAfterBack.status) + ', box ends ' +
      JSON.stringify(savedAfterBack.box.slice(-30)) + ', stored ends ' + JSON.stringify(savedAfterBack.stored.slice(-30)));

    /* ---- an ordinary load leaves alone what is already on screen ---- */

    // `pageshow` ends every load, not only Back, and on this page `load` waits
    // for the person's photos, so the editor can be in use before either fires.
    // Repainting the whole form there wiped what the person had in front of
    // them: the error a Save had just shown, and a date typed halfway. The
    // photo is held until both are in place, and the check says so if the load
    // was not held. A context of its own, so the held photo stays out of the
    // account the rest of this spec uses, and with the service worker kept
    // out, so the photo's request goes straight from the page to the route.
    const held = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
    try {
      const heldPage = held.page;
      let releasePhoto = null;
      const photoGate = new Promise(function (resolve) { releasePhoto = resolve; });
      await held.context.route('https://photo.e2e.invalid/**', async function (route) {
        await photoGate;
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
        });
      });
      await h.signIn(heldPage, ctx.base);
      await heldPage.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid,
          { profile: { photos: ['https://photo.e2e.invalid/held.png'] } });
      });
      await heldPage.addInitScript(function () {
        window.addEventListener('pageshow', function () { window.__e2eShown = true; });
      });
      await heldPage.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
      await heldPage.waitForSelector('#profile-main:not(.hidden)');
      await heldPage.fill('#input-name', '');
      await heldPage.click('#save-btn');
      await heldPage.fill('#input-birthdate', '');
      await heldPage.click('#input-birthdate');
      await heldPage.keyboard.type('1');
      const beforeLoad = await heldPage.evaluate(function () {
        return {
          held: document.readyState !== 'complete' && !window.__e2eShown,
          error: document.getElementById('error-name').textContent.trim(),
          halfTyped: document.getElementById('input-birthdate').validity.badInput
        };
      });
      releasePhoto();
      await heldPage.waitForFunction(function () { return window.__e2eShown === true; });
      const afterLoad = await heldPage.evaluate(function () {
        return {
          error: document.getElementById('error-name').textContent.trim(),
          name: document.getElementById('input-name').value,
          halfTyped: document.getElementById('input-birthdate').validity.badInput
        };
      });
      t.check('a load that ends after the editor is in use keeps the error on screen and a date typed halfway',
        beforeLoad.held && beforeLoad.error !== '' && beforeLoad.halfTyped &&
          afterLoad.error === beforeLoad.error && afterLoad.name === '' && afterLoad.halfTyped &&
          held.errors.length === 0,
        (beforeLoad.held ? '' : 'the photo did not hold the load, so this tested nothing — ') +
          JSON.stringify({ beforeLoad: beforeLoad, afterLoad: afterLoad, errors: held.errors.slice(0, 3) }));
    } finally {
      await held.context.close();
    }

    /* ---- a location label emptied by hand stays empty ---- */

    // The label box and the coordinates are separate things: emptying the box
    // keeps the city's coordinates, which is all distance scoring uses. The save
    // used to put a label back — the nearest bundled city — while the form, the
    // live preview and the unsaved-changes baseline all went on recording the
    // empty box. So the deleted label returned on the next visit, and Discard
    // after that save repainted from a stored document the baseline had never
    // seen, which left "Unsaved changes." with nothing to save.
    await page.selectOption('#select-city', { label: 'Denver, CO' });
    await page.fill('#input-location', '');
    await page.click('#save-btn');
    // The submit handler marks the button busy before its first await, so this
    // cannot pass before the save has begun — and it waits for the whole save,
    // where the status line changes part-way through it.
    await page.waitForFunction(function () {
      return !document.getElementById('save-btn').hasAttribute('aria-busy');
    });
    const labelSaved = (await page.textContent('#save-status')).trim();
    // Discard comes before the reload on purpose: a reload takes a fresh baseline
    // from whatever was stored, which is exactly the mismatch it would hide.
    await page.fill('#input-bio', (await page.inputValue('#input-bio')) + ' Typed, then thrown away.');
    await page.click('#discard-btn');
    await h.clickModalAction(page, 'Discard');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const afterDiscard = {
      status: (await page.textContent('#save-status')).trim(),
      discardEnabled: await page.locator('#discard-btn').isEnabled()
    };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const storedPlace = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return (doc && doc.profile && doc.profile.location) || null;
    });
    const reloadedLabel = await page.inputValue('#input-location');

    t.check('a location label emptied before saving is still empty after a reload',
      labelSaved === 'Saved just now.' && reloadedLabel === '' &&
      !!storedPlace && storedPlace.label === '' && storedPlace.lat === 39.7392,
      'status ' + JSON.stringify(labelSaved) + ', box ' + JSON.stringify(reloadedLabel) +
      ', stored ' + JSON.stringify(storedPlace));
    t.check('and Discard after that save gets back to saved, not to "Unsaved changes."',
      !/unsaved/i.test(afterDiscard.status) && !afterDiscard.discardEnabled, JSON.stringify(afterDiscard));

    /* ---- a photo link the rules would refuse, refused here instead ---- */

    // `firestore.rules` bounds the photo list by the total characters across all
    // six, because rules can measure a joined list and cannot walk one. That makes
    // the form the only place a person can be told *which* link is the problem: a
    // save that trips the rule comes back as `permission-denied` naming no field.
    // So the refusal has to happen here, and it has to say why.
    const badgeBefore = (await page.textContent('#photo-badge')).trim();
    await page.fill('#input-photo', 'https://example.com/' + 'x'.repeat(1200) + '.png');
    await page.click('#btn-add-photo');
    const photoError = (await page.textContent('#error-photo')).trim();

    t.check('an over-long photo link is refused by the form', photoError.length > 0, photoError);

    t.check('and the message says how far over it is, not just that it is over',
      /\d+ characters too long/.test(photoError), photoError);

    const badgeAfterBad = (await page.textContent('#photo-badge')).trim();
    t.check('and the link is not added',
      badgeAfterBad === badgeBefore, badgeBefore + ' → ' + badgeAfterBad);

    // The control. A cap that refuses everything is a broken field, not a cap, and
    // every check above would read the same against one.
    await page.fill('#input-photo', 'https://example.com/ordinary.png');
    await page.click('#btn-add-photo');
    const badgeAfterGood = (await page.textContent('#photo-badge')).trim();
    t.check('but a link of ordinary length still goes on',
      badgeAfterGood !== badgeBefore, badgeBefore + ' → ' + badgeAfterGood);

    /* ---- the city picker's placeholder ---- */

    // "Choose a city…" carries the value '', and `Number('')` is 0 — the index
    // of Portland, OR. Choosing it moved the account to Portland. The field's own
    // hint tells people to "leave this blank" if their city is not listed, which
    // was an instruction to trigger exactly that. Seattle first, so the bug has
    // something to overwrite: starting from Portland would hide it.
    await page.selectOption('#select-city', { label: 'Seattle, WA' });
    const picked = await page.inputValue('#input-location');
    await page.selectOption('#select-city', '');
    const afterBlank = {
      label: await page.inputValue('#input-location'),
      picker: await page.evaluate(function () {
        const select = document.getElementById('select-city');
        return select.options[select.selectedIndex] ? select.options[select.selectedIndex].text : '';
      }),
      status: (await page.textContent('#location-status')).trim()
    };
    t.check('picking a city fills the location', picked === 'Seattle, WA', picked);
    t.check('choosing "Choose a city…" afterwards leaves the location alone — it does not become Portland',
      afterBlank.label === 'Seattle, WA' && !/45\.5/.test(afterBlank.status), JSON.stringify(afterBlank));
    t.check('and the picker goes back to naming the city the location still is',
      afterBlank.picker === 'Seattle, WA', afterBlank.picker);

    /* ---- a listed city's name typed into the label box ---- */

    // Typing in the label box never moves the coordinates; picking a city and
    // "Use my location" do. The picker used to follow the label alone, so a
    // listed city's name typed over another city turned it to the city typed
    // while the coordinates stayed where they were, with only the status line
    // under the box saying so, and after a reload the picker showed the city
    // typed as the one chosen too. Saved, that is still one city's name at
    // another's coordinates, which every deck measures from: the label is
    // free text, and the check after the reload holds that it is stored as
    // typed, at the coordinates picked. Reloaded first, so the
    // photo link added above is not saved with it, then Seattle picked again.
    // Only the coordinates of the status line are kept: they are all a check
    // reads of it, and the rest pushed the picker off the end of the line a
    // check prints.
    const placeShown = function () {
      return page.evaluate(function () {
        const select = document.getElementById('select-city');
        return {
          label: document.getElementById('input-location').value,
          picker: select.options[select.selectedIndex] ? select.options[select.selectedIndex].text : '',
          status: document.getElementById('location-status').textContent.split(' — ')[0].trim()
        };
      });
    };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    await page.selectOption('#select-city', { label: 'Seattle, WA' });
    await page.fill('#input-location', 'Tokyo, JP');
    const typedCity = await placeShown();
    await savedProfile(page);
    const storedTyped = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return (doc && doc.profile && doc.profile.location) || null;
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const reloadedCity = await placeShown();
    t.check('a listed city\'s name typed into the label box leaves the picker on "Choose a city…" while the coordinates are another city\'s',
      typedCity.label === 'Tokyo, JP' && typedCity.picker === 'Choose a city…' &&
        typedCity.status === 'Using 47.61°N, 122.33°W',
      JSON.stringify(typedCity));
    t.check('and saved that way, "Tokyo, JP" at Seattle\'s coordinates opens with the picker on "Choose a city…"',
      reloadedCity.label === 'Tokyo, JP' && reloadedCity.picker === 'Choose a city…' &&
        reloadedCity.status === 'Using 47.61°N, 122.33°W' &&
        !!storedTyped && storedTyped.label === 'Tokyo, JP' && storedTyped.lat === 47.6062,
      JSON.stringify({ reloaded: reloadedCity, stored: storedTyped }));

    // The same goes for coordinates that change under a label that does not.
    // A save takes up what another tab stored meanwhile, and here that tab
    // stored a position about 2 km from Seattle's centre as "Seattle, WA", the
    // name "Use my location" gives one. The save that took it up left the
    // picker on Seattle, WA.
    await page.selectOption('#select-city', { label: 'Seattle, WA' });
    await savedProfile(page);
    const pickedSaved = await placeShown();
    await page.evaluate(async function () {
      await window.ZC.store.updateUser(window.ZC.auth.current.uid,
        { profile: { location: { label: 'Seattle, WA', lat: 47.62, lng: -122.35 } } });
    });
    await page.fill('#input-bio', (await page.inputValue('#input-bio')) + ' Saved after a move.');
    await savedProfile(page);
    const tookUpPlace = await placeShown();
    t.check('and a save that takes up other coordinates stored under the same label in another tab moves the picker to "Choose a city…"',
      pickedSaved.picker === 'Seattle, WA' && tookUpPlace.label === 'Seattle, WA' &&
        tookUpPlace.picker === 'Choose a city…' && tookUpPlace.status === 'Using 47.62°N, 122.35°W',
      JSON.stringify({ after: tookUpPlace, pickedFirst: pickedSaved.picker }));

    // With no coordinates at all, the name typed turned the picker to that city
    // as well, and Save was refused with "Pick a city from the list" under a
    // picker already showing it. Left unsaved: the next load drops it.
    await page.click('#btn-clear-location');
    await page.fill('#input-location', 'Seattle, WA');
    await page.click('#save-btn');
    const unplaced = await placeShown();
    const unplacedError = (await page.textContent('#error-location')).trim();
    t.check('and with the location cleared, the same name typed leaves the picker on "Choose a city…" beside the error asking for one',
      unplaced.label === 'Seattle, WA' && unplaced.picker === 'Choose a city…' &&
        /^No location set\./.test(unplaced.status) && /^Pick a city from the list/.test(unplacedError),
      JSON.stringify({ picker: unplaced.picker, label: unplaced.label, error: unplacedError }));

    // And "Use my location", which names a position within 25 km of a listed
    // city after it, the city's own name for one, while the coordinates stay
    // the position's, rounded to two decimals. The picker followed the name
    // and showed that city for a position 2 km from its centre. Played
    // through the browser's own answer: the permission granted and the
    // position set on the context, 47.62, -122.35, which the page names
    // "Seattle, WA". Left unsaved, like the cleared location before it.
    await ctx.session.context.grantPermissions(['geolocation'], { origin: ctx.base });
    await ctx.session.context.setGeolocation({ latitude: 47.62, longitude: -122.35 });
    await page.click('#btn-locate');
    await page.waitForFunction(function () {
      return /^Using /.test(document.getElementById('location-status').textContent) &&
        !document.getElementById('btn-locate').hasAttribute('aria-busy');
    }, null, { timeout: 5000 }).catch(function () {});
    const located = await placeShown();
    t.check('and a position from "Use my location", named for the city it is near, leaves the picker on "Choose a city…"',
      located.label === 'Seattle, WA' && located.picker === 'Choose a city…' && located.status === 'Using 47.62°N, 122.35°W',
      JSON.stringify(located));

    /* ---- a save while the interest list is missing ---- */

    // Loading filters the stored interests through the list seed-data.js
    // publishes, so when that one file does not arrive `state.interests` comes
    // out empty — not because the person has none, but because nothing could
    // recognise them. The page says so ("interests cannot be edited right now")
    // and then wrote the empty list back on any save: change a bio, lose every
    // interest. Blocked for exactly one page load, then read back from the store.
    const storedBefore = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return (doc && doc.profile && doc.profile.interests) || [];
    });
    // The page is controlled by the service worker, and a worker's own fetches
    // never reach Playwright's routing — measured: zero hits, with the real
    // file served. So the worker is unregistered first, which leaves the NEXT
    // navigation uncontrolled (app.js registers again on it, but a page is only
    // controlled from the one after). Fulfilled rather than aborted, so nothing
    // has to be excused as a network error: a script that loads and publishes
    // nothing is the state under test.
    await page.evaluate(function () {
      return navigator.serviceWorker.getRegistrations().then(function (regs) {
        return Promise.all(regs.map(function (reg) { return reg.unregister(); }));
      });
    });
    let seedRequests = 0;
    const missingSeed = function (route) {
      seedRequests += 1;
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* the interest list did not arrive */' });
    };
    await page.context().route('**/js/seed-data.js', missingSeed);
    await page.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const missingNotice = /could not be loaded/i.test(await page.textContent('#interest-groups'));
    await page.fill('#input-bio', (await page.inputValue('#input-bio')) + ' And one more line.');
    await page.click('#save-btn');
    await page.waitForFunction(function () {
      return /saved|could not/i.test(document.getElementById('save-status').textContent);
    });
    await page.context().unroute('**/js/seed-data.js', missingSeed);
    const storedAfter = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return (doc && doc.profile && doc.profile.interests) || [];
    });
    t.check('a save made while the interest list is missing leaves the stored interests alone',
      missingNotice && seedRequests > 0 && storedBefore.length > 0 &&
      JSON.stringify(storedAfter) === JSON.stringify(storedBefore),
      (missingNotice ? '' : 'the missing-list notice never showed (' + seedRequests +
        ' routed request(s)), so this tested nothing — ') +
      storedBefore.length + ' interest(s) before, ' + storedAfter.length + ' after');

    /* ---- settings ---- */
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#theme-group');

    // The same restore on this page: the discovery sliders came back from Back
    // where they had been left, unsaved, while their read-outs had been painted
    // from the stored preferences — "25 to 44" beside a handle at 40, and a
    // Save that wrote the handles. The recorder above is still armed.
    await page.waitForFunction(function () { return document.getElementById('input-name').value !== ''; });
    await page.locator('#age-min').fill('40');
    await page.locator('#distance').fill('20');
    await Promise.all([
      page.waitForURL(h.pageUrl('dashboard')),
      page.locator('a[href*="dashboard"]:visible').first().click()
    ]);
    await page.waitForSelector('#deck-stack .swipe-card');
    await page.goBack();
    await page.waitForFunction(function () {
      return !!window.__e2eAtPageshow && document.getElementById('input-name').value !== '';
    });
    const sliders = await page.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      const prefs = doc.preferences || {};
      const min = Number(document.getElementById('age-min').value);
      const max = Number(document.getElementById('age-max').value);
      const km = Number(document.getElementById('distance').value);
      return {
        restored: window.__e2eAtPageshow.ageMin.indexOf('40') !== -1 && window.__e2eAtPageshow.distance.indexOf('20') !== -1 &&
          prefs.ageMin !== 40 && prefs.maxDistanceKm !== 20,
        handles: min + '-' + max + ', ' + km + ' km',
        stored: prefs.ageMin + '-' + prefs.ageMax + ', ' + prefs.maxDistanceKm + ' km',
        ageAgrees: document.getElementById('age-value').textContent === (min === max ? min + ' only' : min + ' to ' + max),
        distanceAgrees: document.getElementById('distance-value').textContent ===
          (km >= 500 ? 'Anywhere' : 'Up to ' + km + ' km away'),
        ageValue: document.getElementById('age-value').textContent,
        distanceValue: document.getElementById('distance-value').textContent
      };
    });
    t.check('after Back, the discovery read-outs describe the sliders beside them',
      sliders.restored && sliders.ageAgrees && sliders.distanceAgrees,
      (sliders.restored ? '' : 'the browser restored nothing, so this tested nothing — ') + JSON.stringify(sliders));

    /* ---- a pause saved in one tab survives a discovery save from an older one ---- */

    // The discovery form sent all five of its preferences on every save. So
    // with Settings open in two tabs, "Show me in other people's decks" turned
    // off and saved in one, and only the distance changed and saved in the
    // other, opened before it, that tab's switch, still showing on, went out
    // with the distance and put the paused profile back in every deck. The
    // older tab's save is held while an age handle is moved, because the save
    // takes the stored preferences into the form when it comes back, and a
    // handle moved meanwhile has to stay where it was moved.
    const discoveryBefore = await page.evaluate(async function () {
      return (await window.ZC.store.getUser(window.ZC.auth.current.uid)).preferences;
    });
    const olderSettings = ctx.session.watch(await ctx.session.context.newPage());
    try {
      await olderSettings.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await olderSettings.waitForFunction(function () {
        return document.getElementById('input-name').value !== '';
      });
      const savedDiscovery = function (tab) {
        return tab.waitForFunction(function () {
          return /^Saved/.test(document.getElementById('discovery-status').textContent.trim());
        }, null, { timeout: 10000 }).catch(function () {});
      };
      await page.click('label.switch:has(#switch-discoverable)');
      await page.click('#save-discovery');
      await savedDiscovery(page);
      const km = discoveryBefore.maxDistanceKm === 80 ? 90 : 80;
      const movedMin = discoveryBefore.ageMin === 30 ? 31 : 30;
      const olderSwitchBefore = await olderSettings.isChecked('#switch-discoverable');
      await olderSettings.locator('#distance').fill(String(km));
      await olderSettings.evaluate(function () {
        const store = window.ZC.store;
        const real = store.updateUser;
        const gate = new Promise(function (resolve) { window.__e2eReleaseSave = resolve; });
        store.updateUser = function () {
          const args = arguments;
          store.updateUser = real;
          window.__e2eSaveHeld = true;
          return gate.then(function () { return real.apply(store, args); });
        };
      });
      await olderSettings.click('#save-discovery');
      const held = await olderSettings.waitForFunction(function () { return window.__e2eSaveHeld === true; },
        null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      await olderSettings.locator('#age-min').fill(String(movedMin));
      await olderSettings.evaluate(function () { if (window.__e2eReleaseSave) window.__e2eReleaseSave(); });
      await savedDiscovery(olderSettings);
      const afterOlderDiscovery = await olderSettings.evaluate(async function () {
        const prefs = (await window.ZC.store.getUser(window.ZC.auth.current.uid)).preferences;
        const min = Number(document.getElementById('age-min').value);
        const max = Number(document.getElementById('age-max').value);
        return {
          stored: { discoverable: prefs.discoverable, km: prefs.maxDistanceKm, ageMin: prefs.ageMin },
          shown: {
            discoverable: document.getElementById('switch-discoverable').checked,
            km: Number(document.getElementById('distance').value),
            ageMin: min,
            ageAgrees: document.getElementById('age-value').textContent ===
              (min === max ? min + ' only' : min + ' to ' + max)
          }
        };
      });
      // The older tab's switch still showing "on" when it saved is what makes
      // this a test: a tab that had somehow picked the pause up would pass.
      t.check('a pause saved in one Settings tab survives a distance saved from one opened before it',
        olderSwitchBefore === true && afterOlderDiscovery.stored.discoverable === false &&
          afterOlderDiscovery.stored.km === km,
        'older tab\'s switch before its save ' + (olderSwitchBefore ? 'on' : 'off') + ', ' +
          JSON.stringify(afterOlderDiscovery.stored));
      t.check('and that tab takes the pause up, so its switch shows what is stored',
        afterOlderDiscovery.shown.discoverable === false && afterOlderDiscovery.shown.km === km,
        JSON.stringify(afterOlderDiscovery.shown));
      t.check('but an age handle moved while its save was out stays where it was moved, unsaved',
        held && afterOlderDiscovery.shown.ageMin === movedMin && afterOlderDiscovery.shown.ageAgrees &&
          afterOlderDiscovery.stored.ageMin !== movedMin,
        (held ? '' : 'the save was not held, so this tested nothing — ') + JSON.stringify(afterOlderDiscovery));
    } finally {
      await olderSettings.close();
    }
    // Back to the preferences the rest of the spec was written against.
    await page.evaluate(async function (prefs) {
      await window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: prefs });
    }, discoveryBefore);

    // Each wait is bounded and its answer is the check. With no bound of its
    // own, a theme that never applied ran out the session's twenty-second
    // default and threw, recorded as "spec ran to completion", and the check
    // after it was `true`.
    const themed = function (want) {
      return page.waitForFunction(function (value) {
        return document.documentElement.getAttribute('data-theme') === value;
      }, want, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    };
    // The radio itself is visually hidden inside its chip, so click the label
    // the way a person does.
    await page.click('label.chip[for="theme-dark"]');
    t.check('choosing dark applies the theme immediately', await themed('dark'),
      'data-theme=' + (await page.getAttribute('html', 'data-theme')));

    await page.click('label.chip[for="theme-light"]');
    t.check('choosing light applies the theme immediately', await themed('light'),
      'data-theme=' + (await page.getAttribute('html', 'data-theme')));

    /* ---- a theme chosen in one tab, on the others ---- */

    // A theme save has each other open tab re-read the account (app.js
    // `accountChanged`), and app.js there applies the theme of every copy it
    // hears, on whatever page it is. The save used to tell no tab, so they
    // kept the old theme until some other save (the notifications switch, a
    // plan switch) made them re-read; nothing here pings, so the save has to
    // get there by itself. Settings painted its radios once, from the copy it
    // loaded with, so a second Settings tab turned dark beside a Light radio
    // still ticked, and picking Light there did nothing: a radio already
    // ticked fires no change.

    // A loop in the page rather than waitForFunction, whose wait an async
    // predicate ends at once: the promise it returns is truthy. Bounded at
    // five seconds, and the answer is whether the store got there.
    const themeStored = function (tab, want) {
      return tab.evaluate(async function (value) {
        const uid = window.ZC.auth.current.uid;
        for (let i = 0; i < 50; i += 1) {
          const doc = await window.ZC.store.getUser(uid);
          if (doc && doc.preferences && doc.preferences.theme === value) return true;
          await new Promise(function (resolve) { setTimeout(resolve, 100); });
        }
        return false;
      }, want);
    };
    const storedTheme = function (tab) {
      return tab.evaluate(async function () {
        const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
        return doc && doc.preferences ? doc.preferences.theme : null;
      });
    };
    const themeShown = function (tab) {
      return tab.evaluate(function () {
        const ticked = document.querySelector('#theme-group input[name="theme"]:checked');
        return {
          page: document.documentElement.getAttribute('data-theme') || 'system',
          radio: ticked ? ticked.value : null,
          chips: Array.prototype.map.call(document.querySelectorAll('#theme-group .is-selected input'),
            function (input) { return input.value; }).join(','),
          status: document.getElementById('appearance-status').textContent.trim()
        };
      });
    };
    await themeStored(page, 'light');
    const themeTab = ctx.session.watch(await ctx.session.context.newPage());
    await themeTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await themeTab.waitForFunction(function () {
      return document.getElementById('input-name').value !== '';
    });
    const themeTabBefore = await themeShown(themeTab);
    // And a tab on another page, which has only app.js to follow the account:
    // ready once it holds its copy, which is what a ping is checked against.
    const themeDeck = ctx.session.watch(await ctx.session.context.newPage());
    await themeDeck.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await themeDeck.waitForFunction(function () {
      return !!(window.ZC && window.ZC.auth && window.ZC.auth.doc && window.ZC.auth.doc.uid);
    });
    const themeDeckBefore = await themeDeck.evaluate(function () {
      return document.documentElement.getAttribute('data-theme') || 'system';
    });
    await page.click('label.chip[for="theme-dark"]');
    const darkStored = await themeStored(page, 'dark');
    // Bounded, and the radios read once the page there has the theme are the
    // check: app.js applies it from the same copy that Settings is handed.
    const turnsDark = function (tab) {
      return tab.waitForFunction(function () {
        return document.documentElement.getAttribute('data-theme') === 'dark';
      }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    };
    const themeTabDark = await turnsDark(themeTab);
    const themeTabAfter = await themeShown(themeTab);
    t.check('a theme chosen in one Settings tab reaches a second one by itself, on its page and its radios',
      themeTabBefore.page === 'light' && themeTabBefore.radio === 'light' && darkStored && themeTabDark &&
        themeTabAfter.radio === 'dark' && themeTabAfter.chips === 'dark' && themeTabAfter.status === 'Theme set to dark.',
      JSON.stringify({ before: themeTabBefore, after: themeTabAfter }));
    const themeDeckDark = await turnsDark(themeDeck);
    await themeDeck.close();
    t.check('and a tab open on another page takes it as well',
      themeDeckBefore === 'light' && darkStored && themeDeckDark,
      'the dashboard tab was ' + themeDeckBefore + ' and ' + (themeDeckDark ? 'turned dark' : 'did not turn dark'));

    await themeTab.click('label.chip[for="theme-light"]');
    const lightApplied = await themeTab.waitForFunction(function () {
      return document.documentElement.getAttribute('data-theme') === 'light';
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const lightSaved = await themeStored(themeTab, 'light');
    const themeTabPicked = Object.assign(await themeShown(themeTab), { stored: await storedTheme(themeTab) });
    t.check('and picking the theme it showed before applies it there and saves it',
      lightApplied && lightSaved && themeTabPicked.radio === 'light', JSON.stringify(themeTabPicked));

    // Dark again there, with that save held in the store, while a copy read
    // before it lands: this tab announces a change, so that one re-reads the
    // account and finds light. app.js applies the copy's theme, and Settings
    // painting it as well would put the radios back under a click that is
    // still being saved. Light is put in the store here first, so the copy
    // is stale whatever the steps above left; the theme of every copy that
    // tab is handed is recorded, so the check knows the stale one arrived.
    await themeTab.evaluate(function () {
      window.__e2eThemeCopies = [];
      window.ZC.auth.onChange(function (doc) {
        window.__e2eThemeCopies.push(doc && doc.preferences ? doc.preferences.theme : null);
      });
      const store = window.ZC.store;
      const real = store.updateUser;
      const gate = new Promise(function (resolve) { window.__e2eReleaseTheme = resolve; });
      store.updateUser = function () {
        const args = arguments;
        store.updateUser = real;
        window.__e2eThemeHeld = true;
        return gate.then(function () { return real.apply(store, args); });
      };
    });
    await themeTab.waitForFunction(function () { return window.__e2eThemeCopies.length > 0; });
    const themeCopiesBefore = await themeTab.evaluate(function () { return window.__e2eThemeCopies.length; });
    await page.evaluate(async function () {
      await window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: { theme: 'light' } });
    });
    await themeTab.click('label.chip[for="theme-dark"]');
    const themeHeld = await themeTab.waitForFunction(function () { return window.__e2eThemeHeld === true; },
      null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.ZC.app.accountChanged(); });
    const themeStaleLanded = await themeTab.waitForFunction(function (seen) {
      return window.__e2eThemeCopies.length > seen;
    }, themeCopiesBefore, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const themeMidSave = await themeShown(themeTab);
    const themeCopiesMidSave = await themeTab.evaluate(function () { return window.__e2eThemeCopies.slice(); });
    await themeTab.evaluate(function () { window.__e2eReleaseTheme(); });
    // The save re-reads the account once its write is in and hands that copy
    // out too, so what is shown after it is what the save settled on.
    const themeSaved = await themeTab.waitForFunction(function (seen) {
      return window.__e2eThemeCopies.length > seen;
    }, themeCopiesMidSave.length, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const themeSettled = Object.assign(await themeShown(themeTab), { stored: await storedTheme(themeTab) });
    await themeTab.close();
    const themeStale = themeStaleLanded && themeCopiesMidSave[themeCopiesBefore] === 'light';
    t.check('but a copy that lands while its own theme is still saving leaves that theme on the page and its radios',
      themeHeld && themeStale && themeMidSave.page === 'dark' && themeMidSave.radio === 'dark' &&
        themeSaved && themeSettled.page === 'dark' && themeSettled.radio === 'dark' && themeSettled.stored === 'dark',
      (themeHeld && themeStale ? '' : 'the save was not held or no stale copy landed, so this tested nothing — ') +
        JSON.stringify({ midSave: themeMidSave, saved: themeSaved, settled: themeSettled }));
    // Back to light, from this tab, as the checks below were written against.
    // Its save had this tab re-read the account; a copy that lands after the
    // click below may be from before it, so it is waited for first. Not a
    // check: the checks above are what it is about.
    await page.waitForFunction(function () {
      return document.documentElement.getAttribute('data-theme') === 'dark' &&
        document.getElementById('theme-dark').checked;
    }, null, { timeout: 5000 }).catch(function () {});
    await page.click('label.chip[for="theme-light"]');
    await themed('light');
    await themeStored(page, 'light');

    /* ---- a theme change that did not save is put back ---- */

    // A failed save left the clicked theme on the page, beside a line saying
    // it was "applied in this browser". The browser kept it only until the
    // page took up a copy of the account again: a reload brought the
    // profile's theme back, after painting the clicked one first from the
    // choice app.js had stored. It is put back now, the way the notifications
    // switch below puts itself back, and the stored choice with it, which is
    // the one the next page load paints first. Failed at the facade, as that
    // switch's save is.
    await page.evaluate(function () {
      window.__zcRealUpdateUser = window.ZC.store.updateUser;
      window.ZC.store.updateUser = function () {
        return Promise.reject(new Error('That preference could not be saved.'));
      };
    });
    await page.click('label.chip[for="theme-dark"]');
    const themeRefused = await page.waitForFunction(function () {
      return /could not/i.test(document.getElementById('appearance-status').textContent);
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const themeAfterRefusal = Object.assign(await themeShown(page), {
      remembered: await page.evaluate(function () { return window.localStorage.getItem('zc.theme'); }),
      stored: await storedTheme(page)
    });
    await page.evaluate(function () { window.ZC.store.updateUser = window.__zcRealUpdateUser; });
    t.check('a theme change that failed to save is put back, here and in what the next page load paints first',
      themeRefused && themeAfterRefusal.page === 'light' && themeAfterRefusal.radio === 'light' &&
        themeAfterRefusal.chips === 'light' && themeAfterRefusal.remembered === 'light' &&
        themeAfterRefusal.stored === 'light' &&
        themeAfterRefusal.status === 'Could not save that, so the theme is still light.',
      JSON.stringify(themeAfterRefusal));

    // Two clicks before the first save settles, the second refused first and
    // the first saved after it. Each save decided for itself when it failed:
    // the second's skipped the put-back, the first still being out, and the
    // first's success had nothing to put back, so the page stayed on the
    // second, never saved, under "Theme set to system." Both saves are held
    // at the facade and let go in that order.
    await page.evaluate(function () {
      const store = window.ZC.store;
      const real = store.updateUser;
      window.__zcRealUpdateUser = real;
      window.__e2eThemeGates = [];
      store.updateUser = function () {
        const args = arguments;
        return new Promise(function (resolve, reject) {
          window.__e2eThemeGates.push({
            pass: function () { resolve(real.apply(store, args)); },
            refuse: function () { reject(new Error('That preference could not be saved.')); }
          });
        });
      };
    });
    await page.click('label.chip[for="theme-dark"]');
    await page.click('label.chip[for="theme-system"]');
    const bothHeld = await page.waitForFunction(function () { return window.__e2eThemeGates.length === 2; },
      null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    if (bothHeld) {
      await page.evaluate(function () { window.__e2eThemeGates[1].refuse(); });
      await page.evaluate(function () { window.__e2eThemeGates[0].pass(); });
    }
    const overlapSettled = await page.waitForFunction(function () {
      return /could not/i.test(document.getElementById('appearance-status').textContent);
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.ZC.store.updateUser = window.__zcRealUpdateUser; });
    const themeAfterOverlap = Object.assign(await themeShown(page), {
      remembered: await page.evaluate(function () { return window.localStorage.getItem('zc.theme'); }),
      stored: await storedTheme(page)
    });
    t.check('and two clicks whose second save fails before the first goes through leave the theme that went through',
      bothHeld && overlapSettled && themeAfterOverlap.stored === 'dark' && themeAfterOverlap.page === 'dark' &&
        themeAfterOverlap.radio === 'dark' && themeAfterOverlap.remembered === 'dark' &&
        themeAfterOverlap.status === 'Could not save that, so the theme is still dark.',
      (bothHeld ? '' : 'the two saves were not both held, so this tested nothing — ') + JSON.stringify(themeAfterOverlap));
    // Back to light, as the checks below were written against.
    await page.click('label.chip[for="theme-light"]');
    await themed('light');
    await themeStored(page, 'light');

    /* ---- a notifications change that did not save is not announced as made ---- */

    // `#appearance-status` is a live region, and unlike the toast it stays on the
    // page. A failed save put the switch back and raised a toast that is gone
    // after 3.2 seconds, and left the status line announcing the change that had
    // just failed — beside a switch showing the opposite. The write is failed at the
    // facade, the seam both adapters share, because the demo store's own write
    // does not fail by itself.
    const notifyBefore = await page.isChecked('#switch-notifications');
    // And a tab of the same account that is already open when the switch
    // changes, for the check after the control below. Each tab keeps its own
    // copy of the account's document, which only the Settings tab re-read
    // after the save, so this one went on showing the count, and updating it,
    // on focus too. Its badge carrying the count first is what makes an empty
    // one afterwards mean the switch.
    const badgeTab = ctx.session.watch(await ctx.session.context.newPage());
    await badgeTab.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await badgeTab.waitForSelector('#deck-stack .swipe-card');
    const badgeTabBefore = await unreadAgainstBadge(badgeTab);
    // With the keyboard focus on its Matches link, in the header on a desktop
    // and the tab bar on a phone, for the check after that one. Every auth
    // change built both bars again, and the copy of the account this tab
    // re-reads when the switch is saved is one: the focus fell off the link
    // to <body>, and Enter left the tab where it was.
    const navMatches = ctx.viewport.key === 'mobile'
      ? '[data-zc-tabbar] a[href$="matches.html"]'
      : '[data-zc-nav] .nav-links a[href$="matches.html"]';
    await badgeTab.focus(navMatches);
    const navFocusBefore = await badgeTab.evaluate(function (selector) {
      window.__e2eFocused = document.querySelector(selector);
      return document.activeElement === window.__e2eFocused;
    }, navMatches);
    // And a second Settings tab, for the checks after that one. It re-read its
    // copy of the document on the save too, but its own switch went on showing
    // the copy it was painted from, and read "on".
    const switchTab = ctx.session.watch(await ctx.session.context.newPage());
    await switchTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await switchTab.waitForFunction(function () {
      return document.getElementById('input-name').value !== '';
    });
    const switchTabBefore = await switchTab.isChecked('#switch-notifications');
    ctx.session.expectConsoleError(/Could not save the notification preference/);
    await page.evaluate(function () {
      window.__zcRealUpdateUser = window.ZC.store.updateUser;
      window.ZC.store.updateUser = function () {
        return Promise.reject(new Error('That preference could not be saved.'));
      };
    });
    await page.click('label.switch:has(#switch-notifications)');
    await page.waitForSelector('.toast-host .toast-error');
    const notifyFailed = await page.evaluate(function () {
      return {
        checked: document.getElementById('switch-notifications').checked,
        status: document.getElementById('appearance-status').textContent.trim()
      };
    });
    await page.evaluate(function () { window.ZC.store.updateUser = window.__zcRealUpdateUser; });
    ctx.session.expectConsoleError(null);
    // The switch going back is what proves the failure branch ran at all; the
    // sentence is what this is about.
    t.check('a notifications change that failed to save says so, and names the state it left',
      notifyFailed.checked === notifyBefore && /could not/i.test(notifyFailed.status) &&
      notifyFailed.status.indexOf('still ' + (notifyBefore ? 'on' : 'off')) !== -1,
      'switch ' + (notifyFailed.checked ? 'on' : 'off') + ', status ' + JSON.stringify(notifyFailed.status));

    // Turned off and back on before the first save settles, both saves
    // refused, the first one first. That is the order in which two saves made
    // with no connection failed in firebase mode, against the emulators. Each
    // failed save put the switch back from its own click alone, so the second
    // turned it off and said notifications were "still off" while they were
    // stored on, and nothing re-read the account to put that right. Both
    // saves are held at the facade and refused in that order, each refusal
    // run through before the next. In a Settings tab of its own, closed
    // after, so a switch left wrong there is reported here and not by the
    // checks below, which go on from this page's switch.
    const overlapTab = ctx.session.watch(await ctx.session.context.newPage());
    await overlapTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await overlapTab.waitForFunction(function () {
      return document.getElementById('input-name').value !== '';
    });
    ctx.session.expectConsoleError(/Could not save the notification preference/);
    await overlapTab.evaluate(function () {
      const store = window.ZC.store;
      const real = store.updateUser;
      window.__e2eNotifyGates = [];
      store.updateUser = function () {
        const args = arguments;
        return new Promise(function (resolve, reject) {
          window.__e2eNotifyGates.push({
            pass: function () { resolve(real.apply(store, args)); },
            refuse: function () { reject(new Error('That preference could not be saved.')); }
          });
        });
      };
    });
    await overlapTab.click('label.switch:has(#switch-notifications)');
    await overlapTab.click('label.switch:has(#switch-notifications)');
    const notifyBothHeld = await overlapTab.waitForFunction(function () {
      return window.__e2eNotifyGates.length === 2;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    // A refusal's catch and finally run in microtasks, all of them before the
    // next task, so one task after each is enough to read what it left.
    const notifyOverlap = await overlapTab.evaluate(async function () {
      const afterEach = [];
      const gates = window.__e2eNotifyGates;
      for (let i = 0; i < gates.length; i += 1) {
        gates[i].refuse();
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        afterEach.push({
          checked: document.getElementById('switch-notifications').checked,
          status: document.getElementById('appearance-status').textContent.trim()
        });
      }
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        afterEach: afterEach,
        stored: !(doc && doc.preferences && doc.preferences.notifications === false)
      };
    });
    ctx.session.expectConsoleError(null);
    await overlapTab.close();
    const notifyAfterBoth = notifyOverlap.afterEach[notifyOverlap.afterEach.length - 1] || {};
    t.check('and two changes whose saves both fail, the first one first, leave the switch as stored and say so',
      notifyBothHeld && notifyOverlap.stored === notifyBefore && notifyAfterBoth.checked === notifyBefore &&
        notifyAfterBoth.status ===
          'Could not save that, so in-app notifications are still ' + (notifyBefore ? 'on' : 'off') + '.',
      (notifyBothHeld ? '' : 'the two saves were not both held, so this tested nothing — ') +
        JSON.stringify(notifyOverlap));
    // And nothing is decided while the latest click's save is still out: read
    // after the first refusal, with the second save held, the switch and the
    // line beside it are still the second click's. A put-back made by each
    // failed save for itself, from the page's copy of the account, passes the
    // check above, since both saves fail there and that copy holds what is
    // stored; it is the deferral this holds.
    const notifyAfterFirst = notifyOverlap.afterEach[0] || {};
    t.check('and the first refusal, with the second click\'s save still out, leaves the switch and its line on that second click',
      notifyBothHeld && notifyAfterFirst.checked === notifyBefore &&
        notifyAfterFirst.status === 'In-app notifications ' + (notifyBefore ? 'on' : 'off') + '.',
      (notifyBothHeld ? '' : 'the two saves were not both held, so this tested nothing — ') +
        JSON.stringify(notifyAfterFirst));

    // The second save refused before the first goes through, the order the
    // theme's check above holds. A put-back made by the second's refusal, the
    // first still out, went by the page's copy of the account, which did not
    // have the first click yet, and the first save going through after it
    // left the switch where that put it: back where it was before both
    // clicks, with users/{uid} holding the first click's value. The ping the
    // save that goes through sends the other tabs is held in this tab, and
    // the stored value is put back after, so the tabs the checks below read
    // are told nothing of it.
    const orderTab = ctx.session.watch(await ctx.session.context.newPage());
    await orderTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await orderTab.waitForFunction(function () {
      return document.getElementById('input-name').value !== '';
    });
    ctx.session.expectConsoleError(/Could not save the notification preference/);
    await orderTab.evaluate(function () {
      const store = window.ZC.store;
      const real = store.updateUser;
      window.__e2eNotifyGates = [];
      window.__e2ePings = 0;
      window.ZC.app.accountChanged = function () { window.__e2ePings += 1; };
      store.updateUser = function () {
        const args = arguments;
        return new Promise(function (resolve, reject) {
          window.__e2eNotifyGates.push({
            pass: function () { resolve(real.apply(store, args)); },
            refuse: function () { reject(new Error('That preference could not be saved.')); }
          });
        });
      };
    });
    await orderTab.click('label.switch:has(#switch-notifications)');
    await orderTab.click('label.switch:has(#switch-notifications)');
    const orderBothHeld = await orderTab.waitForFunction(function () {
      return window.__e2eNotifyGates.length === 2;
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    if (orderBothHeld) {
      await orderTab.evaluate(function () { window.__e2eNotifyGates[1].refuse(); });
      await orderTab.evaluate(function () { window.__e2eNotifyGates[0].pass(); });
    }
    const firstStored = 'Could not save that, so in-app notifications are still ' + (notifyBefore ? 'off' : 'on') + '.';
    await orderTab.waitForFunction(function (want) {
      return document.getElementById('appearance-status').textContent.trim() === want;
    }, firstStored, { timeout: 5000 }).catch(function () {});
    const notifyFirstThrough = await orderTab.evaluate(async function () {
      const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
      return {
        checked: document.getElementById('switch-notifications').checked,
        status: document.getElementById('appearance-status').textContent.trim(),
        stored: !(doc && doc.preferences && doc.preferences.notifications === false),
        pings: window.__e2ePings
      };
    });
    ctx.session.expectConsoleError(null);
    // Put back through the held facade, its gate passed at once.
    await orderTab.evaluate(function (was) {
      const back = window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: { notifications: was } });
      window.__e2eNotifyGates[window.__e2eNotifyGates.length - 1].pass();
      return back.then(function () { return true; });
    }, notifyBefore);
    await orderTab.close();
    t.check('and two changes whose second save fails before the first goes through leave the switch as the first one stored it, and say so',
      orderBothHeld && notifyFirstThrough.stored === !notifyBefore && notifyFirstThrough.checked === !notifyBefore &&
        notifyFirstThrough.status === firstStored,
      (orderBothHeld ? '' : 'the two saves were not both held, so this tested nothing — ') +
        JSON.stringify(notifyFirstThrough));

    // The control: the same click with the store back saves and is announced as
    // made — a handler that only ever said "could not" would pass the checks above.
    await page.click('label.switch:has(#switch-notifications)');
    const notifyStored = await page.evaluate(async function (want) {
      const uid = window.ZC.auth.current.uid;
      for (let i = 0; i < 50; i += 1) {
        const doc = await window.ZC.store.getUser(uid);
        const prefs = (doc && doc.preferences) || {};
        if ((prefs.notifications !== false) === want) return want;
        await new Promise(function (resolve) { setTimeout(resolve, 100); });
      }
      return !want;
    }, !notifyBefore);
    const notifySaved = (await page.textContent('#appearance-status')).trim();
    t.check('and with the store back, the same change is saved and announced as made',
      notifyStored === !notifyBefore &&
      notifySaved === 'In-app notifications ' + (notifyBefore ? 'off' : 'on') + '.',
      'stored ' + (notifyStored ? 'on' : 'off') + ', status ' + JSON.stringify(notifySaved));

    // The other tab is brought to the front the way a person goes back to it,
    // and the count it showed has to be gone by then or soon after: bounded,
    // and the answer is the check.
    await badgeTab.bringToFront();
    await badgeTab.evaluate(function () {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const badgeTabCleared = await badgeTab.waitForFunction(function () {
      const node = document.querySelector('[data-badge="matches"]');
      return !!node && node.textContent.trim() === '';
    }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const badgeTabAfter = await unreadAgainstBadge(badgeTab);
    // The badge is empty once that tab has taken the copy up, so the focus
    // read now is the focus after it. Enter is bounded, and where it took the
    // tab is part of the answer.
    const navFocusAfter = await badgeTab.evaluate(function () {
      const node = document.activeElement;
      return {
        kept: !!node && node === window.__e2eFocused && node.isConnected,
        on: node ? node.tagName + (node.getAttribute('href') ? ' ' + node.getAttribute('href') : '') : null
      };
    });
    await badgeTab.keyboard.press('Enter');
    const navEntered = await badgeTab.waitForURL(h.pageUrl('matches'), { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    const navEnteredAt = badgeTab.url();
    await badgeTab.close();
    await page.bringToFront();
    t.check('a tab already open when the switch goes off stops showing the count as well',
      notifyBefore && notifyStored === false && badgeTabBefore.unread > 0 &&
        badgeTabBefore.badge === String(badgeTabBefore.unread) &&
        badgeTabCleared && badgeTabAfter.unread > 0 && badgeTabAfter.badge === '',
      JSON.stringify({ before: badgeTabBefore, after: badgeTabAfter }));
    t.check('and keyboard focus on its Matches link stays there while it does, so Enter goes to Matches',
      navFocusBefore && badgeTabCleared && navFocusAfter.kept && navEntered,
      'focus before ' + (navFocusBefore ? 'on the link' : 'not on the link') + ', after on ' + navFocusAfter.on +
        '; Enter left the tab at ' + navEnteredAt);

    // Bounded, and the answer is the check. Its status line is read with it,
    // and has to say the switch is off: the change was not made from this
    // tab, so the line is empty until something here announces it.
    const switchShown = function () {
      return switchTab.evaluate(function () {
        return {
          checked: document.getElementById('switch-notifications').checked,
          status: document.getElementById('appearance-status').textContent.trim()
        };
      });
    };
    await switchTab.waitForFunction(function () {
      return document.getElementById('switch-notifications').checked === false;
    }, null, { timeout: 5000 }).catch(function () {});
    const switchTabAfter = await switchShown();
    t.check('and a second Settings tab shows the switch as stored, off, and says so',
      switchTabBefore === true && notifyStored === false && switchTabAfter.checked === false &&
        switchTabAfter.status === 'In-app notifications off.',
      'switch before ' + (switchTabBefore ? 'on' : 'off') + ', after ' + JSON.stringify(switchTabAfter));

    // Turned back on there, with that save held in the store, while a copy of
    // the document read before it lands: the first tab announces a change,
    // so the second re-reads its copy and finds "off". Painting that would
    // put the switch back under a click that is still being saved. Every
    // copy the tab is handed is counted, so the check knows the stale one
    // arrived.
    await switchTab.evaluate(function () {
      window.__e2eCopies = 0;
      window.ZC.auth.onChange(function () { window.__e2eCopies += 1; });
      const store = window.ZC.store;
      const real = store.updateUser;
      const gate = new Promise(function (resolve) { window.__e2eReleaseSave = resolve; });
      store.updateUser = function () {
        const args = arguments;
        store.updateUser = real;
        window.__e2eSaveHeld = true;
        return gate.then(function () { return real.apply(store, args); });
      };
    });
    await switchTab.waitForFunction(function () { return window.__e2eCopies > 0; });
    const copiesBefore = await switchTab.evaluate(function () { return window.__e2eCopies; });
    await switchTab.click('label.switch:has(#switch-notifications)');
    const switchHeld = await switchTab.waitForFunction(function () { return window.__e2eSaveHeld === true; },
      null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.ZC.app.accountChanged(); });
    const staleLanded = await switchTab.waitForFunction(function (seen) { return window.__e2eCopies > seen; },
      copiesBefore, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const switchMidSave = await switchShown();
    const copiesMidSave = await switchTab.evaluate(function () { return window.__e2eCopies; });
    await switchTab.evaluate(function () { window.__e2eReleaseSave(); });
    // The save re-reads the document once its write is in and hands that copy
    // out too; what is left of it after that runs before the next task, so
    // the switch read after it is the switch the save settled on.
    const switchSaved = await switchTab.waitForFunction(function (seen) { return window.__e2eCopies > seen; },
      copiesMidSave, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const switchSettled = Object.assign(await switchShown(), {
      stored: await switchTab.evaluate(async function () {
        const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
        return !(doc && doc.preferences && doc.preferences.notifications === false);
      })
    });
    t.check('but a copy that lands while its own switch is still saving leaves the switch as it was clicked',
      switchHeld && staleLanded && switchMidSave.checked === true && switchSaved &&
        switchSettled.stored === true && switchSettled.checked === true &&
        switchSettled.status === 'In-app notifications on.',
      (switchHeld && staleLanded ? '' : 'the save was not held or no copy landed, so this tested nothing — ') +
        JSON.stringify({ midSave: switchMidSave, saved: switchSaved, settled: switchSettled }));

    // Off there now, while a copy read before that save lands only after it:
    // the first tab announces a change, and the re-read that starts here
    // reads the document at once but is held until the save's own re-read
    // has landed. Refreshes were published in the order their reads landed,
    // so the older copy came last, and with the save settled nothing kept it
    // off the switch: it went back on. Releasing it waits a task, so what is
    // read after is what that copy left.
    await switchTab.evaluate(function () {
      const store = window.ZC.store;
      const real = store.getUser;
      store.getUser = function (uid) {
        store.getUser = real;
        return real.call(store, uid).then(function (copy) {
          window.__e2eReadHeld = true;
          return new Promise(function (resolve) {
            window.__e2eReleaseRead = function () {
              resolve(copy);
              return new Promise(function (done) { setTimeout(done, 0); });
            };
          });
        });
      };
    });
    await page.evaluate(function () { window.ZC.app.accountChanged(); });
    const readHeld = await switchTab.waitForFunction(function () { return window.__e2eReadHeld === true; },
      null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const copiesBeforeOff = await switchTab.evaluate(function () { return window.__e2eCopies; });
    await switchTab.click('label.switch:has(#switch-notifications)');
    const offSaved = await switchTab.waitForFunction(function (seen) { return window.__e2eCopies > seen; },
      copiesBeforeOff, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const copiesAfterOff = await switchTab.evaluate(function () { return window.__e2eCopies; });
    if (readHeld) await switchTab.evaluate(function () { return window.__e2eReleaseRead(); });
    const switchAfterOlder = Object.assign(await switchShown(), {
      handedOut: (await switchTab.evaluate(function () { return window.__e2eCopies; })) - copiesAfterOff,
      stored: await switchTab.evaluate(async function () {
        const doc = await window.ZC.store.getUser(window.ZC.auth.current.uid);
        return !(doc && doc.preferences && doc.preferences.notifications === false);
      })
    });
    await switchTab.close();
    t.check('and a copy read before a save of its own, landing after it, leaves the switch as saved',
      readHeld && offSaved && switchAfterOlder.handedOut === 0 && switchAfterOlder.stored === false &&
        switchAfterOlder.checked === false && switchAfterOlder.status === 'In-app notifications off.',
      (readHeld && offSaved ? '' : 'the read was not held or the save did not land, so this tested nothing — ') +
        JSON.stringify(switchAfterOlder));
    // Back to off, as the checks below were written against.
    await page.evaluate(async function () {
      await window.ZC.store.updateUser(window.ZC.auth.current.uid, { preferences: { notifications: false } });
    });

    /* ---- a reports list that could not be read is not an empty one ---- */

    // The store answered every failed read of the reports with `[]`, and the page
    // drew `[]` as "You have not reported anyone." — a statement of fact, on the
    // one panel that is also the only way to retract a report, while the report
    // sat in the queue. The page's own "Could not load your reports" was out of
    // reach for a read that failed. Here the reports cannot be read for one page
    // load: the storage read underneath the store fails, so the store's own
    // failure path is the one that runs.
    const reportsFiled = await page.evaluate(async function () {
      const uid = window.ZC.auth.current.uid;
      await window.ZC.store.reportUser(uid, 'maya-okonkwo', 'harassment', 'Filed by the e2e suite.');
      return (await window.ZC.store.getMyReports(uid)).length;
    });
    await page.addInitScript(function () {
      if (window.sessionStorage.getItem('e2e.unreadableReports') !== '1') return;
      const getItem = window.Storage.prototype.getItem;
      window.Storage.prototype.getItem = function (key) {
        if (key === 'zc.demo.reports') throw new Error('e2e: the reports store cannot be read');
        return getItem.apply(this, arguments);
      };
    });
    await page.evaluate(function () { window.sessionStorage.setItem('e2e.unreadableReports', '1'); });
    ctx.session.expectConsoleError(/Could not load your reports/);
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function () {
      const status = document.getElementById('reports-status').textContent.trim();
      return status !== '' && status !== 'Loading your reports…';
    });
    const unreadable = (await page.textContent('#reports-status')).trim();
    ctx.session.expectConsoleError(null);
    await page.evaluate(function () { window.sessionStorage.removeItem('e2e.unreadableReports'); });

    t.check('reports that could not be read are reported as unread, not as none filed',
      reportsFiled === 1 && /could not load/i.test(unreadable) && !/have not reported/i.test(unreadable),
      reportsFiled + ' filed; status ' + JSON.stringify(unreadable));

    // And the control that makes the check above mean something: the report was
    // there all along, and the same panel lists it once it can be read.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#reports-list li');
    const readable = await page.locator('#reports-list li').count();
    t.check('and once the store can be read again, the same panel lists the report', readable === 1,
      'rows=' + readable);

    // The theme is a stored preference, not a per-page toggle.
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    t.check('the chosen theme carries to the next page',
      (await page.getAttribute('html', 'data-theme')) === 'light');

    // The switch flipped above is stored on the profile, and Settings says it
    // puts the number of unread messages on Matches. Nothing read it: with it
    // off, the badge went on counting unread messages exactly as before.
    const notifyOffBadge = await unreadAgainstBadge(page);
    t.check('with in-app notifications off, the Matches badge stays empty while messages are unread',
      notifyStored === false && notifyOffBadge.unread > 0 && notifyOffBadge.badge === '',
      'stored ' + (notifyStored ? 'on' : 'off') + ', ' + JSON.stringify(notifyOffBadge));

    // Onboarding hands people back to the page they were headed for. A guard
    // or the sign-up form sends someone to profile.html?onboarding=1 with the
    // page they asked for as ?next=, and "Start matching" used to go to the
    // deck regardless: a link to a conversation or the plans page was lost the
    // moment someone made an account to see it.
    await page.goto(ctx.base + '/profile.html?onboarding=1&next=' + encodeURIComponent('/subscription.html'),
      { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    await page.click('#start-btn');
    await page.waitForURL(function (url) { return !h.pageUrl('profile').test(url.href); });
    const landed = page.url();
    t.check('finishing onboarding goes on to the page it was asked for',
      landed.indexOf(ctx.base + '/') === 0 && h.pageUrl('subscription').test(landed), landed);

    // Signing in as someone else in another tab moves a signed-in page on as
    // soon as the new account is known, not once its profile has loaded: until
    // then the page is still acting as the account that left. The watching
    // tab's profile read is held so it never loads, and its sign-in page is
    // stubbed so nothing there acts on the made-up account. A context of its
    // own, with the service worker kept out, so the stub is what loads.
    const solo = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
    try {
      const watcher = solo.page;
      await h.signIn(watcher, ctx.base);
      await watcher.route(function (url) { return h.pageUrl('auth').test(url.href); }, function (route) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>held</title>' });
      });
      await watcher.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await watcher.waitForSelector('#match-list .match-row');
      await watcher.evaluate(function () {
        window.ZC.store.getUser = function () { return new Promise(function () {}); };
      });
      const switcher = solo.watch(await solo.context.newPage());
      await switcher.goto(ctx.base + '/swipe.html', { waitUntil: 'domcontentloaded' });
      await switcher.evaluate(function () {
        localStorage.setItem('zc.demo.session', JSON.stringify({ uid: 'e2e-someone-else' }));
      });
      await watcher.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
      const movedTo = watcher.url();
      const stubbed = (await watcher.title()) === 'held';
      t.check('another tab signing in as someone else moves this one on before the new profile loads',
        stubbed && movedTo.indexOf(ctx.base + '/') === 0 && /[?&]next=/.test(movedTo), movedTo);
      t.check('and the tabs doing it log no errors', solo.errors.length === 0, solo.errors.slice(0, 3).join(' | '));
    } finally {
      await solo.context.close();
    }

    // Signing out in one tab is signing out in all of them. The other tab used
    // to carry on as the account that had just left: its open conversations
    // stayed on screen, the composer live, and a message sent from it was
    // stored under that account. Run last, because it ends the session.
    //
    // One of the other tabs is the profile editor with an edit not saved yet.
    // It asks before it is left, and that question is the person's: the tab
    // leaving because the account has gone is not them leaving. It asked
    // anyway, so the way to the sign-in page waited on a "Leave site?" prompt,
    // and answered "Stay" it kept the signed-out editor on screen. This tab's
    // dialogs are recorded and accepted, so it goes either way and the checks
    // read whether it was asked. The reload is the control: it shows the
    // question is there to be asked at all in this tab.
    const other = ctx.session.watch(await ctx.session.context.newPage());
    await other.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await other.waitForSelector('#match-list .match-row');
    const editing = ctx.session.watch(await ctx.session.context.newPage());
    const editingAsked = [];
    editing.on('dialog', function (dialog) {
      editingAsked.push(dialog.type());
      return dialog.accept();
    });
    await editing.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
    await editing.waitForSelector('#profile-main:not(.hidden)');
    await editing.fill('#input-bio', 'An edit the reload is asked about.');
    await editing.reload({ waitUntil: 'domcontentloaded' });
    await editing.waitForSelector('#profile-main:not(.hidden)');
    const askedOnReload = editingAsked.splice(0);
    // A page the back-forward cache restores is in use again, and so is the
    // question. Here the page hears `zc:leaving`, as it does on its way out, and
    // is then hidden and restored — the same synthetic pair 03 uses, because
    // this Chromium restores nothing from the cache itself. An edit made after
    // that is asked about on reload like any other.
    await editing.evaluate(function () {
      window.dispatchEvent(new Event('zc:leaving'));
      window.dispatchEvent(new Event('pagehide'));
      let show;
      try {
        show = new PageTransitionEvent('pageshow', { persisted: true });
      } catch (err) {
        show = new Event('pageshow');
        Object.defineProperty(show, 'persisted', { value: true });
      }
      window.dispatchEvent(show);
    });
    await editing.fill('#input-bio', 'An edit made on a page restored after it was left.');
    await editing.reload({ waitUntil: 'domcontentloaded' });
    await editing.waitForSelector('#profile-main:not(.hidden)');
    const askedAfterRestore = editingAsked.splice(0);
    await editing.fill('#input-bio', 'An edit nobody saved before another tab signed out.');
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main [data-signout]');
    await page.click('main [data-signout]');
    await page.waitForURL(h.pageUrl('swipe'));
    await other.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
    await editing.waitForURL(h.pageUrl('auth'), { timeout: 10000 }).catch(function () {});
    const otherTab = other.url();
    const editingTab = editing.url();
    await other.close();
    await editing.close();
    t.check('signing out in one tab takes the other tabs off their signed-in pages',
      otherTab.indexOf(ctx.base + '/') === 0 && h.pageUrl('auth').test(otherTab) && /[?&]next=/.test(otherTab),
      otherTab);
    t.check('the profile editor asks before an unsaved edit is reloaded away',
      askedOnReload.length === 1 && askedOnReload[0] === 'beforeunload', JSON.stringify(askedOnReload));
    t.check('and asks again on a page restored after it was left',
      askedAfterRestore.length === 1 && askedAfterRestore[0] === 'beforeunload', JSON.stringify(askedAfterRestore));
    t.check('but a sign-out in another tab takes it to the sign-in page without asking',
      editingAsked.length === 0 && h.pageUrl('auth').test(editingTab) && /[?&]next=/.test(editingTab),
      JSON.stringify({ asked: editingAsked, at: editingTab.replace(ctx.base, '') }));

    // And with an unsaved edit, the profile page's own Sign out goes without
    // asking: app.js says `zc:leaving` before it leaves for the landing page,
    // for the same reason. Signed in again, because the checks above ended
    // the session; it ends again here. The nav's Sign out is hidden at the
    // mobile width, where Settings carries the control, so the click is
    // dispatched to it: app.js handles it the same way at every width. The
    // session accepts every native dialog (see harness.openSession), so the
    // page goes either way and this records whether it was asked.
    await h.signIn(page, ctx.base);
    await page.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    await page.fill('#input-bio', 'An edit nobody saved before Sign out.');
    const ownAsked = [];
    const recordOwn = function (dialog) { ownAsked.push(dialog.type()); };
    page.on('dialog', recordOwn);
    try {
      await page.locator('[data-zc-nav] [data-signout]').dispatchEvent('click');
      await page.waitForURL(h.pageUrl('swipe'), { timeout: 10000 }).catch(function () {});
    } finally {
      page.off('dialog', recordOwn);
    }
    const signedOutTo = page.url();
    t.check('and the profile page\'s own Sign out, with an edit unsaved, goes to the landing page without asking',
      ownAsked.length === 0 && h.pageUrl('swipe').test(signedOutTo),
      JSON.stringify({ asked: ownAsked, at: signedOutTo.replace(ctx.base, '') }));

    /* ---- a demo reset reaches the tabs already open ---- */

    // "Reset demo data" rebuilds the account from the seed and reloads the
    // page it was pressed on. The other open tabs held their own copy of the
    // account, so a plans page went on showing a Premium plan the reset had
    // put back to the seed's Free. In a session of its own, because the
    // reset wipes what this one has made.
    const wiped = await h.openSession(ctx.session.context.browser(), ctx.viewport, { serviceWorkers: 'block' });
    try {
      const resetter = wiped.page;
      await h.signIn(resetter, ctx.base);
      await resetter.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
          plan: 'premium', planSince: new Date().toISOString()
        });
      });
      const plansTab = wiped.watch(await wiped.context.newPage());
      await plansTab.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
      const planShown = function () {
        return plansTab.evaluate(function () {
          return {
            card: document.getElementById('plan-badge').textContent.trim(),
            premiumButton: document.getElementById('premium-cta').textContent.trim()
          };
        });
      };
      const premiumFirst = await plansTab.waitForFunction(function () {
        return document.getElementById('plan-badge').textContent.trim() === 'Premium (simulated)';
      }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      await resetter.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await resetter.waitForFunction(function () {
        return document.getElementById('input-name').value !== '';
      });
      const reloaded = resetter.waitForEvent('load', { timeout: 10000 })
        .then(function () { return true; }, function () { return false; });
      await resetter.click('#reset-demo');
      await h.clickModalAction(resetter, 'Reset it');
      const resetDone = await reloaded;
      // Bounded, and the answer is the check.
      const freeAfter = await plansTab.waitForFunction(function () {
        return document.getElementById('plan-badge').textContent.trim() === 'Free' &&
          document.getElementById('premium-cta').textContent.trim() === 'Switch to Premium (no payment)';
      }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const shownAfter = await planShown();
      t.check('a demo reset in Settings reaches a plans page already open, which shows the seed\'s Free plan, and nothing logs an error',
        premiumFirst && resetDone && freeAfter && wiped.errors.length === 0,
        JSON.stringify({ premiumFirst: premiumFirst, reloaded: resetDone, after: shownAfter, errors: wiped.errors.slice(0, 3) }));
    } finally {
      await wiped.context.close();
    }

    /**
     * Rename the account from Settings in a tab of its own, as somebody with
     * the profile editor open in another tab would, and close that tab.
     * @param {string} name the new display name
     * @returns {Promise<void>}
     */
    async function renameInSettings(name) {
      // Into the session's own list, so the spec's closing no-errors check covers
      // this tab too.
      const settingsTab = ctx.session.watch(await ctx.session.context.newPage());
      await settingsTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await settingsTab.waitForFunction(function () {
        return document.getElementById('input-name').value !== '';
      });
      await settingsTab.fill('#input-name', name);
      await settingsTab.click('#save-account');
      await settingsTab.waitForFunction(function () {
        return document.getElementById('account-status').textContent.trim() === 'Saved.';
      });
      await settingsTab.close();
    }
  }
};
