/* A photo link that does not load is drawn as the profile's stand-in. */
'use strict';

const GONE = 'https://photos.example.test/gone.jpg';

/**
 * Every profile picture the selector names that is drawn as a broken image,
 * and how many show the dead link at all, so a page that never drew the
 * pictures cannot pass.
 * @param {Object} p a Playwright Page
 * @param {string} selector the pictures to read
 * @returns {Promise<{count:number, broken:string[], dead:number}>}
 */
function pictures(p, selector) {
  return p.evaluate(function (args) {
    const all = Array.prototype.slice.call(document.querySelectorAll(args.selector));
    return {
      count: all.length,
      broken: all.filter(function (img) { return img.complete && img.naturalWidth === 0; })
        .map(function (img) { return img.className + ' ' + (img.getAttribute('src') || '').slice(0, 50); }),
      dead: all.filter(function (img) { return img.getAttribute('src') === args.gone; }).length
    };
  }, { selector: selector, gone: GONE });
}

/**
 * Wait until every picture the selector names has loaded something to draw.
 * Not only `complete`: a failed picture is complete before its `error` event
 * has had its turn, so a stand-in put in by that event would be missed.
 * Answered rather than thrown; a broken picture never gets there.
 * @param {Object} p a Playwright Page
 * @param {string} selector the pictures to wait for
 * @returns {Promise<boolean>}
 */
function settled(p, selector) {
  return p.waitForFunction(function (sel) {
    const all = document.querySelectorAll(sel);
    return all.length > 0 && Array.prototype.every.call(all, function (img) { return img.complete && img.naturalWidth > 0; });
  }, selector, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
}

/**
 * Pass until somebody who has already liked this account is on top of the
 * deck, and answer with their uid; null when the deck runs out first.
 * @param {Object} page a Playwright Page
 * @param {Object} h the harness
 * @returns {Promise<string|null>}
 */
async function likerOnTop(page, h) {
  const likers = await page.evaluate(function () {
    return window.ZC.store.getLikesReceived(window.ZC.auth.current.uid).then(function (list) {
      return list.map(function (doc) { return doc.uid; });
    });
  });
  for (let i = 0; i < 20; i += 1) {
    const uid = await page.evaluate(function () {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return card ? card.dataset.uid || null : null;
    });
    if (!uid || likers.indexOf(uid) !== -1) return uid;
    await h.pressDeckKey(page, 'ArrowLeft', await h.topCardName(page));
  }
  return null;
}

module.exports = {
  title: 'A photo link that does not load',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    // The host is up, and the picture is gone from it. Its answer is held
    // while a page draws everything checked there, as a slow host holds it,
    // so that each picture is drawn with the link before the first one fails:
    // after that the page draws the stand-in for the link from the start, and
    // a picture drawn then would pass with no fallback of its own.
    let asked = 0;
    let held = null;
    const hold = function () {
      let open = null;
      const until = new Promise(function (resolve) { open = resolve; });
      held = { until: until, open: open };
    };
    const answer = function () {
      if (held) held.open();
      held = null;
    };
    await page.context().route('https://photos.example.test/**', async function (route) {
      asked += 1;
      if (held) await held.until;
      // A request whose page has gone is answered to nobody.
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }).catch(function () {});
    });
    ctx.session.expectNetworkErrors(true);
    try {
      await h.signIn(page, ctx.base);
      // Everybody links that picture as their first photo, the visitor too,
      // whose own picture the match burst draws beside the other one's, as
      // each one's own profile editor stores a link it accepted, and the
      // visitor is on Premium, which shows the faces of who liked them.
      await page.evaluate(function (gone) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const users = JSON.parse(localStorage.getItem(store.KEYS.users));
        Object.keys(users).forEach(function (uid) {
          users[uid].profile.photos = [gone];
        });
        users[me].plan = 'premium';
        localStorage.setItem(store.KEYS.users, JSON.stringify(users));
      }, GONE);

      /* ---- the deck and the match burst ---- */

      hold();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#deck-stack .swipe-card .swipe-photo', { state: 'attached', timeout: 5000 });
      const liker = await likerOnTop(page, h);
      let burst = false;
      if (liker) {
        await page.keyboard.press('ArrowRight');
        burst = await page.waitForSelector('.match-burst', { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      }
      answer();
      const deckDone = await settled(page, '#deck-stack .swipe-card .swipe-photo');
      const deck = await pictures(page, '#deck-stack .swipe-card .swipe-photo');
      t.check('a photo link the host answers 404 for is drawn as the profile\'s stand-in on the deck\'s cards, never as a broken image',
        asked > 0 && deckDone && deck.count > 0 && deck.broken.length === 0 && deck.dead === 0,
        JSON.stringify({ asked: asked, deck: deck }));
      const burstDone = burst && await settled(page, '.match-burst img.match-avatar');
      const avatars = await pictures(page, '.match-burst img.match-avatar');
      t.check('and in the match burst',
        burstDone && avatars.count === 2 && avatars.broken.length === 0 && avatars.dead === 0,
        JSON.stringify({ liker: liker, burst: burst, avatars: avatars }));
      await h.closeBurst(page);

      /* ---- the matches page ---- */

      hold();
      await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#match-list .match-row');
      const likersShown = await page.waitForSelector('#likes-card:not(.hidden) #likes-body img.new-match-avatar', { timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      await page.click('#match-list .match-row');
      await page.waitForSelector('#chat-input');
      await page.click('#chat-menu');
      await h.clickModalAction(page, 'View profile');
      await page.waitForSelector('.modal-backdrop .swipe-card .swipe-photo');
      answer();
      const LIST = 'main img.match-row-avatar, main img.new-match-avatar';
      const listDone = await settled(page, LIST);
      const list = await pictures(page, LIST);
      const faces = await pictures(page, '#likes-body img.new-match-avatar');
      t.check('and on the matches page: the new matches, the conversation rows and who liked you',
        likersShown && listDone && list.count > 0 && list.broken.length === 0 && list.dead === 0 && faces.count > 0,
        JSON.stringify({ list: list, whoLikedYou: faces.count }));
      const headDone = await settled(page, '#chat-peer-photo');
      const head = await pictures(page, '#chat-peer-photo');
      const cardDone = await settled(page, '.modal-backdrop .swipe-card .swipe-photo');
      const card = await pictures(page, '.modal-backdrop .swipe-card .swipe-photo');
      t.check('and in a conversation\'s header and the match\'s full card',
        headDone && head.count === 1 && head.broken.length === 0 && head.dead === 0 &&
          cardDone && card.count === 1 && card.broken.length === 0 && card.dead === 0,
        JSON.stringify({ head: head, card: card }));
      // Closed once the half second has passed within which a press is still
      // the rest of the run before it (h.waitOutRun), as in 03-matches.
      await h.waitOutRun(page);
      await h.clickModalAction(page, 'Close');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });

      /* ---- drawn again ---- */

      // A message sent in the open conversation brings the page a fresh copy
      // of the list, which draws the rows and the header again. Each is to
      // start on the stand-in: the host is not asked for the link again, and
      // the header's picture is never set back to it.
      const askedBefore = asked;
      await page.evaluate(function () {
        const img = document.getElementById('chat-peer-photo');
        window.__e2eHeadSrc = [];
        new MutationObserver(function () { window.__e2eHeadSrc.push(img.getAttribute('src')); })
          .observe(img, { attributes: true, attributeFilter: ['src'] });
      });
      const text = 'Sent past a photo that does not load, at ' + ctx.viewport.label;
      await page.fill('#chat-input', text);
      await page.click('#chat-send');
      const listed = await page.waitForFunction(function (needle) {
        return Array.prototype.some.call(document.querySelectorAll('#match-list .match-row-preview'), function (node) {
          return node.textContent.indexOf(needle) !== -1;
        });
      }, text, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      // Settled, every request the drawing made has been answered.
      const againDone = await settled(page, LIST + ', #chat-peer-photo');
      const again = await pictures(page, LIST + ', #chat-peer-photo');
      const headSet = await page.evaluate(function () { return window.__e2eHeadSrc; });
      t.check('and drawn again once a message is sent, they start on the stand-in: the host is not asked for the link again, and the header is never set back to it',
        listed && againDone && asked === askedBefore && again.broken.length === 0 && again.dead === 0 &&
          headSet.indexOf(GONE) === -1,
        JSON.stringify({
          listed: listed, askedAgain: asked - askedBefore, again: again,
          headSet: headSet.map(function (src) { return src.slice(0, 40); })
        }));
    } finally {
      answer();
      ctx.session.expectNetworkErrors(false);
    }
  }
};
