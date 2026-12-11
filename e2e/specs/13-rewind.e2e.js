/* Rewind, and the one thing it must never do.

   The deck refuses to rewind across a match — "you two already have a
   conversation" — and it decides that from `entry.matched`, a flag stamped on
   the history entry when the swipe was saved and never looked at again. It is
   true only for the swipe that *completed* the pair.

   The case it cannot see is the ordinary one. You like somebody who has not
   liked you back: no match, flag false, correctly. They like you back a minute
   later while your card is still the last thing in your history. Now the match
   exists for both of you, either of you can already have written in it, and
   the flag still says there is nothing there. The old code deleted the match
   and every message in it, told nobody, and the other person's conversation
   simply disappeared.

   So the refusal moved into the store, where the database can be asked, and
   this spec drives the whole thing through the browser: swipe, have them like
   back through the real store exactly as their own device would, then press
   the button. Nothing may be deleted, and the page has to say why — in the
   toast and in the live region, because a refusal nobody perceives is the same
   as no refusal at all.

   The happy path is here too. A guard that refused everything would pass every
   check below on its own.

   Note the two waits on storage. A swipe is written *after* its card animates
   away, and the deck declines to rewind one that is still in flight, so
   pressing the button as soon as the deck moves is a race this spec would lose
   intermittently and blame on something else. */
'use strict';

/**
 * Wait until the signed-in account has exactly `count` outbound swipes stored.
 *
 * Polled inside the page, because `page.waitForFunction` cannot wait on the
 * store: a predicate that returns a Promise counts as true the first time it
 * is called, so the wait settled on one read and never waited at all. Measured:
 * with the demo store's swipe write delayed by 150 ms, the rewind below never
 * brought the passed card back, and the spec timed out waiting for it.
 * @param {Object} page a Playwright Page
 * @param {string} uid the signed-in account
 * @param {number} count how many swipes to wait for
 * @returns {Promise<void>} rejects, saying how many there were, after 20 s
 */
async function waitForSwipes(page, uid, count) {
  const stored = await page.evaluate(function (args) {
    const deadline = Date.now() + 20000;
    function poll() {
      return window.ZC.store.getSwipes(args.uid).then(function (list) {
        if (list.length === args.count || Date.now() > deadline) return list.length;
        return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
      });
    }
    return poll();
  }, { uid: uid, count: count });
  if (stored !== count) throw new Error(stored + ' swipe(s) stored after 20 s; waited for ' + count);
}

/** The uids this account has swiped on, in storage order. */
function swipeTargets(page, uid) {
  return page.evaluate(function (id) {
    return window.ZC.store.getSwipes(id).then(function (list) {
      return list.map(function (swipe) { return swipe.to; });
    });
  }, uid);
}

module.exports = {
  title: 'Rewind puts a swipe back, and refuses to take a match down',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    // Rewind is premium-gated, and that gate is spec 11's subject rather than
    // this one's. The plan is set through the store as a fixture: canSpend
    // re-reads the user document on every check, so the deck picks it up with
    // no reload and no dependency on the upgrade page's markup.
    const setup = await page.evaluate(async function () {
      const uid = window.ZC.auth.current.uid;
      await window.ZC.store.updateUser(uid, { plan: 'premium' });
      const budget = await window.ZC.store.canSpend(uid, 'rewinds');
      return { uid: uid, allowed: !!budget.allowed };
    });
    t.check('the account has rewinds to spend, so the button is reachable at all',
      setup.allowed, 'uid=' + setup.uid);

    // Not zero: the demo seed gives this account two conversations, which it
    // could only have by having liked those two people.
    const seeded = (await swipeTargets(page, setup.uid)).length;

    /* ---- 1. a swipe nobody answered comes back ------------------------- */

    // A pass, deliberately: it can never create a match, so this half stays a
    // test of the rewind rather than of who happens to be in the seed.
    const passed = await h.topCardName(page);
    await h.pressDeckKey(page, 'ArrowLeft', passed);
    await waitForSwipes(page, setup.uid, seeded + 1);

    await page.waitForSelector('#btn-rewind:not([disabled])');
    await page.click('#btn-rewind');
    await page.waitForFunction(function (name) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const on = card && card.querySelector('.swipe-name');
      return !!on && on.textContent.trim() === name;
    }, passed);
    t.check('rewinding a pass puts that card back on top', (await h.topCardName(page)) === passed, passed);

    const left = (await swipeTargets(page, setup.uid)).length;
    t.check('and the swipe itself is gone from storage', left === seeded,
      left + ' stored, ' + seeded + ' before the pass');

    /* ---- 2. a swipe that has since become a match does not -------------- */

    // Right-swipe until one lands without a match overlay. Nine of the seeded
    // profiles have already liked this account and match on contact, and those
    // are the case the deck's own flag already covers correctly.
    let liked = null;
    let them = null;
    for (let attempt = 0; attempt < 8 && them === null; attempt += 1) {
      const known = await swipeTargets(page, setup.uid);
      const before = await h.topCardName(page);
      const moved = await h.pressDeckKey(page, 'ArrowRight', before);
      await waitForSwipes(page, setup.uid, known.length + 1);
      const now = await swipeTargets(page, setup.uid);
      const target = now.filter(function (uid) { return known.indexOf(uid) === -1; })[0] || null;
      // Whether the like matched is the store's answer, not the overlay's.
      // pressDeckKey returns once the card moves, which under a slow swipe
      // write is before the match exists, so `moved.burst` can read false for
      // a like that matches a moment later — and the overlay then covers the
      // rewind button. The demo store writes the match in the same call that
      // stores the swipe, so once the swipe is visible the match is too.
      const matched = moved.burst || await page.evaluate(function (args) {
        return window.ZC.store.getMatches(args.me).then(function (list) {
          return list.some(function (match) { return match.otherUid === args.them; });
        });
      }, { me: setup.uid, them: target });
      if (matched) {
        await page.waitForSelector('.match-burst');
        await h.closeBurst(page);
        continue;
      }
      them = target;
      liked = before;
    }
    t.check('a like landed on somebody who had not already liked back', !!them, String(them));
    // Everything below needs somebody to have liked. Stopping cleanly rather
    // than throwing on a null uid keeps the failure readable — and the missing
    // checks still fail the run, because the suite total is claimed.
    if (!them) return;

    // Their device, a minute later. Nothing about the deck's state changes:
    // the history entry still says this swipe made no match, because when it
    // was written that was true.
    const matchId = await page.evaluate(async function (args) {
      const out = await window.ZC.store.recordSwipe(args.them, args.uid, 'like');
      return (out && out.matchId) || null;
    }, { uid: setup.uid, them: them });
    t.check('they like back, and the pair now have a match', !!matchId, String(matchId));

    await page.waitForSelector('#btn-rewind:not([disabled])');
    await page.click('#btn-rewind');
    // Wait for either outcome: the refusal appearing, or the deck putting the
    // card back, which is what the old code did. Waiting only for the refusal
    // would report a regression as a twenty-second timeout on a selector,
    // under the name "spec ran to completion" — the checks below say what
    // actually happened instead.
    await page.waitForFunction(function (name) {
      if (document.querySelector('.toast-warn')) return true;
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const on = card && card.querySelector('.swipe-name');
      return !!on && on.textContent.trim() === name;
    }, liked);

    const refusal = await page.evaluate(function () {
      const toasts = document.querySelectorAll('.toast-warn');
      const status = document.getElementById('deck-status');
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const on = card && card.querySelector('.swipe-name');
      return {
        toast: toasts.length ? (toasts[toasts.length - 1].textContent || '').trim() : '',
        status: status ? (status.textContent || '').trim() : '',
        top: on ? on.textContent.trim() : null
      };
    });
    t.check('the refusal is shown, and says a match is the reason',
      /match/i.test(refusal.toast) && /liked you back/i.test(refusal.toast), refusal.toast);
    t.check('and announced to a screen reader, not only drawn on the screen',
      /match/i.test(refusal.status), refusal.status);
    t.check('the card is not put back on a deck it no longer belongs on',
      refusal.top !== liked, String(refusal.top));

    const survived = await page.evaluate(async function (args) {
      const swipes = await window.ZC.store.getSwipes(args.uid);
      return {
        match: !!(await window.ZC.store.getMatch(args.matchId, args.uid)),
        mine: swipes.filter(function (swipe) { return swipe.to === args.them; }).length
      };
    }, { uid: setup.uid, them: them, matchId: matchId });

    // The half that belongs to somebody who never touched this button.
    t.check('the match survives the refused rewind', survived.match, 'matches/' + matchId);
    t.check('so does the swipe it would have deleted', survived.mine === 1, survived.mine + ' swipe(s)');

    /* ---- 3. a name written right to left, in the rewind's toasts ---- */

    // The toasts that say a rewind put the card back, "<name> is back.", that
    // one was refused, "<name> liked you back — rewind cannot undo a match.",
    // and that one went through while the rest of the update did not, "…
    // <name> is back on top.", quoted the name with nothing around it, and
    // "נועה ל." had its period drawn first, at its right, where its reader
    // starts, at 390x844 and at 1280x800. Everybody the deck could show is
    // given that name, on the plan whose rewinds go through. A pass is
    // rewound; a like on somebody who has not liked this account is answered
    // through the store, as above, and rewound; and a second pass is rewound
    // with the deck's redraw failing once, through ZC.util.photoOf, which
    // building a card calls. Each toast is read with the name in its place
    // (harness.quotedAsWritten). In a session of its own, because everybody is
    // renamed; every card then carries the same name, so the deck is watched
    // by uid.
    const RTL_NAME = 'נועה ל.';
    const rtlSession = await h.openSession(page.context().browser(), ctx.viewport);
    const rtlRead = { shown: [] };
    try {
      const p = rtlSession.page;
      await h.signIn(p, ctx.base);
      const me = await p.evaluate(async function (name) {
        const store = window.ZC.store;
        const uid = window.ZC.auth.current.uid;
        await store.updateUser(uid, { plan: 'premium' });
        const list = await store.listCandidates(uid, { limit: 1000 });
        await Promise.all(list.map(function (doc) { return store.updateUser(doc.uid, { displayName: name }); }));
        return uid;
      }, RTL_NAME);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
      const likers = await p.evaluate(function (uid) {
        return window.ZC.store.getLikesReceived(uid).then(function (list) {
          return list.map(function (doc) { return doc.uid; });
        });
      }, me);
      const topUid = function () {
        return p.evaluate(function () {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return card ? card.dataset.uid || null : null;
        });
      };
      // One swipe, waited for until it is stored; answers whom it was on.
      const swipe = async function (key) {
        const was = await topUid();
        const known = (await swipeTargets(p, me)).length;
        await p.keyboard.press(key);
        await p.waitForFunction(function (uid) {
          if (document.querySelector('.match-burst')) return true;
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return !card || card.dataset.uid !== uid;
        }, was, { timeout: 5000 });
        await waitForSwipes(p, me, known + 1);
        return was;
      };
      const rewind = async function (label, needle) {
        await p.waitForSelector('#btn-rewind:not([disabled])', { timeout: 5000 });
        await p.click('#btn-rewind');
        const tagged = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast'), function (node) {
            if (node.dataset.zcSaid || node.textContent.indexOf(want.needle) === -1) return false;
            node.dataset.zcSaid = want.label;
            return true;
          });
        }, { needle: needle, label: label }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        rtlRead.shown.push({
          label: label,
          drawn: tagged ? await h.quotedAsWritten(p, '.toast-host .toast[data-zc-said="' + label + '"]', RTL_NAME) : null
        });
      };
      await swipe('ArrowLeft');
      await rewind('put back', 'is back.');
      for (let i = 0; i < 12 && likers.indexOf(await topUid()) !== -1; i += 1) await swipe('ArrowLeft');
      const liked = await swipe('ArrowRight');
      await h.closeBurst(p);
      await p.evaluate(function (args) {
        return window.ZC.store.recordSwipe(args.them, args.me, 'like');
      }, { them: liked, me: me });
      await rewind('refused', 'liked you back');
      await swipe('ArrowLeft');
      await p.evaluate(function () {
        const util = window.ZC.util;
        const real = util.photoOf;
        util.photoOf = function () {
          util.photoOf = real;
          throw new Error('Refused once by the e2e suite.');
        };
      });
      await rewind('put back, the rest failed', 'rewind went through');
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      rtlRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await rtlSession.context.close();
    }
    const asWritten = function (one) { return !!one.drawn && one.drawn.ok; };
    // The ones not drawn as written first, each as its reader reads it: the
    // runner shows 160 characters, which leaves no room for their lines.
    const rtlShown = rtlRead.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn) return one.label + ' not drawn';
      return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read);
    });
    t.check('a name written right to left is drawn in its own direction in the toasts of a rewind: put back, refused, and put back with the rest of the update failed',
      !rtlRead.error && rtlRead.shown.length === 3 && rtlRead.shown.every(asWritten) && rtlSession.errors.length === 0,
      (rtlRead.error ? rtlRead.error + '; ' : '') + (rtlSession.errors.length ? rtlSession.errors[0] + '; ' : '') +
        'as their readers read them: ' + rtlShown.join(', '));
  }
};
