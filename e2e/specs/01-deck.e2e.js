/* Landing -> demo sign-in -> the deck, and the keyboard that drives it. */
'use strict';

/**
 * Wait for `selector` to reach `state`, and answer rather than throw.
 *
 * Three checks in this spec used to record a literal `true` straight after a
 * wait for the thing they name. That shape cannot fail. The wait had no bound
 * of its own, only the session's twenty-second default, and running out of it
 * throws; the runner records the throw as "spec ran to completion", so the
 * check that names the regression never prints at all. Measured with the demo
 * button left hidden, Escape left inert and "?" left inert in turn. Answered
 * here instead, the outcome is something a check can say FAIL about.
 * @param {Object} page a Playwright Page
 * @param {string} selector what to wait for
 * @param {string} state 'visible' or 'detached'
 * @returns {Promise<boolean>} whether it got there within five seconds
 */
function reached(page, selector, state) {
  return page.waitForSelector(selector, { state: state, timeout: 5000 })
    .then(function () { return true; }, function () { return false; });
}

/** The uid and the name on the deck's top card; empty strings when there is none. */
function topCard(page) {
  return page.evaluate(function () {
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    const name = card && card.querySelector('.swipe-name');
    return { uid: (card && card.dataset.uid) || '', name: name ? name.textContent.trim() : '' };
  });
}

/**
 * Whether the deck moves off the card `uid` within five seconds: another card
 * on top, or none left. Answered rather than thrown, for the reason `reached`
 * gives.
 * @param {Object} page a Playwright Page
 * @param {string} uid the card that was on top
 * @returns {Promise<boolean>}
 */
function movedOff(page, uid) {
  return page.waitForFunction(function (was) {
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    return !card || card.dataset.uid !== was;
  }, uid, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
}

/**
 * Whether `predicate(arg)` comes true in the page within five seconds.
 * Answered rather than thrown, for the reason `reached` gives.
 * @param {Object} page a Playwright Page
 * @param {Function} predicate runs in the page
 * @param {*} [arg] handed to the predicate
 * @returns {Promise<boolean>}
 */
function becomes(page, predicate, arg) {
  return page.waitForFunction(predicate, arg, { timeout: 5000 })
    .then(function () { return true; }, function () { return false; });
}

/** The hint under the deck, and whether the Super button can be pressed. */
function budgetShown(page) {
  return page.evaluate(function () {
    const hint = document.getElementById('usage-hint');
    const button = document.getElementById('btn-super');
    return { hint: hint ? hint.textContent.trim() : '', superDisabled: !!(button && button.disabled) };
  });
}

/**
 * The decision the signed-in account has stored on `uid`, looked for until
 * five seconds have passed; null when there is none by then.
 *
 * The polling happens inside the page because `page.waitForFunction` cannot
 * wait on the store. A predicate that returns a Promise counts as true the
 * first time it is called, so the wait settles on that single read and its
 * timeout never applies. Measured: a value set 800 ms later came back as null
 * after 59 ms, and with the demo store's swipe write delayed by 150 ms — a
 * latency, not a regression — the version of the key checks below that waited
 * that way failed all three.
 * @param {Object} page a Playwright Page
 * @param {string} me the signed-in account
 * @param {string} uid the person swiped on
 * @returns {Promise<string|null>} 'pass', 'like' or 'super', or null
 */
function storedAction(page, me, uid) {
  return page.evaluate(function (args) {
    const deadline = Date.now() + 5000;
    function poll() {
      return window.ZC.store.getSwipes(args.me).then(function (list) {
        const swipe = list.filter(function (item) { return item.to === args.uid; })[0];
        if (swipe) return swipe.action;
        if (Date.now() > deadline) return null;
        return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
      });
    }
    return poll();
  }, { me: me, uid: uid });
}

/**
 * What the runs of likes with a write's answer held need, for one session's
 * page signed in as `me`: the day set to so many likes left, or on Premium so
 * many super likes, the first like's answer held once the store has stored
 * and counted it and let go again, every write held before the store and let
 * through or failed in turn, the deck's next budget check or read held before
 * it is answered, or its next reads rejected, swipes and likes made
 * elsewhere, and what the deck shows and what a press of Like or Super came
 * to.
 * @param {Object} p a Playwright Page, signed in
 * @param {string} base the site's origin
 * @param {string} me the signed-in account
 * @returns {Object} the helpers, each named for what it does
 */
function heldLikes(p, base, me) {
  const run = {};
  run.stackOf = function () {
    return p.evaluate(function () {
      return Array.prototype.map.call(
        document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
        function (node) { return node.dataset.uid || ''; });
    });
  };
  // `left` likes left, at least `cards` cards in the stack, and on top
  // somebody who has not liked us, so no match overlay goes up when the held
  // answer is let go. A like after it may match, and its overlay goes up only
  // once the run has been read, and is closed. With `clear`, that many cards
  // from the top are people who have not liked us, for a run that lets the
  // answer of a like after the first through before the run is read.
  run.likesLeft = async function (left, cards, clear) {
    const limit = await p.evaluate(function (args) {
      const store = window.ZC.store;
      return Promise.all([store.canSpend(args.uid, 'likes'), store.getUsage(args.uid)]).then(function (got) {
        const usage = got[1];
        return store.updateUser(args.uid, {
          usage: { date: usage.date, likes: got[0].limit - args.left, superLikes: usage.superLikes, rewinds: usage.rewinds }
        }).then(function () { return got[0].limit; });
      });
    }, { uid: me, left: left });
    await p.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#deck-stack .swipe-card');
    const shown = await becomes(p, function (args) {
      return (document.getElementById('usage-hint').textContent || '').indexOf(args.left + ' of ' + args.all + ' likes left') === 0;
    }, { left: left, all: limit });
    if (!shown) return false;
    return run.likersPassed(cards, clear);
  };
  // As `likesLeft`, on Premium, with `left` super likes left.
  run.superLikesLeft = async function (left, cards) {
    await p.evaluate(function (args) {
      const store = window.ZC.store;
      return store.updateUser(args.uid, { plan: 'premium', planSince: new Date().toISOString() }).then(function () {
        return Promise.all([store.canSpend(args.uid, 'superLikes'), store.getUsage(args.uid)]);
      }).then(function (got) {
        const usage = got[1];
        return store.updateUser(args.uid, {
          usage: { date: usage.date, likes: usage.likes, superLikes: got[0].limit - args.left, rewinds: usage.rewinds }
        });
      });
    }, { uid: me, left: left });
    await p.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#deck-stack .swipe-card');
    const shown = await becomes(p, function (n) {
      return (document.getElementById('usage-hint').textContent || '').split(' · ')[1] === n + ' super likes left';
    }, left);
    if (!shown) return false;
    return run.likersPassed(cards);
  };
  // Pass cards until at least `cards` are left in the stack and the top one,
  // or the top `clear`, are people who have not liked us; false when the
  // stack runs short first.
  run.likersPassed = async function (cards, clear) {
    const likers = await p.evaluate(function (uid) {
      return window.ZC.store.getLikesReceived(uid).then(function (list) {
        return list.map(function (doc) { return doc.uid; });
      });
    }, me);
    for (let i = 0; i < 25; i += 1) {
      const stack = await run.stackOf();
      if (stack.length < cards) return false;
      if (stack.slice(0, clear || 1).every(function (uid) { return likers.indexOf(uid) === -1; })) return true;
      await p.keyboard.press('ArrowLeft');
      if (!(await movedOff(p, stack[0]))) return false;
    }
    return false;
  };
  // The day's likes as stored, looked at until they are all spent or five
  // seconds have passed. Polled in the page, for the reason `storedAction`
  // gives.
  run.allLikesSpent = function () {
    return p.evaluate(function (uid) {
      const store = window.ZC.store;
      const deadline = Date.now() + 5000;
      function poll() {
        return Promise.all([store.getUsage(uid), store.canSpend(uid, 'likes')]).then(function (got) {
          if (got[0].likes === got[1].limit || Date.now() > deadline) return { likes: got[0].likes, limit: got[1].limit };
          return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
        });
      }
      return poll();
    }, me);
  };
  // The day's super likes as stored, looked at as `allLikesSpent` looks at
  // the likes.
  run.allSuperLikesSpent = function () {
    return p.evaluate(function (uid) {
      const store = window.ZC.store;
      const deadline = Date.now() + 5000;
      function poll() {
        return Promise.all([store.getUsage(uid), store.canSpend(uid, 'superLikes')]).then(function (got) {
          if (got[0].superLikes === got[1].limit || Date.now() > deadline) return { superLikes: got[0].superLikes, limit: got[1].limit };
          return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
        });
      }
      return poll();
    }, me);
  };
  // The hint under the deck, what it says of the super likes, whether the
  // limit banner is up, whether Like is disabled, what the deck said last,
  // and every toast up.
  run.deckShows = function () {
    return p.evaluate(function () {
      return {
        hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0],
        superHint: (document.getElementById('usage-hint').textContent || '').split(' · ')[1] || '',
        banner: !document.getElementById('limit-banner').classList.contains('hidden'),
        likeDisabled: document.getElementById('btn-like').disabled,
        said: (document.getElementById('deck-status').textContent || '').trim(),
        toasts: Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
          return (node.textContent || '').trim();
        })
      };
    });
  };
  // Whether what the deck shows says the day's likes are used up.
  run.usedUp = function (shown) {
    return /unavailable/i.test(shown.said) ||
      shown.toasts.some(function (text) { return /used today's likes/.test(text); });
  };
  // What the like pressed on `uid` came to: 'taken' once the card moves off,
  // 'refused' once the deck says the like is unavailable, within five
  // seconds, or 'nothing'.
  run.cameTo = function (uid) {
    return p.waitForFunction(function (was) {
      if (/Like unavailable/.test(document.getElementById('deck-status').textContent || '')) return 'refused';
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !card || card.dataset.uid !== was ? 'taken' : false;
    }, uid, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); }, function () { return 'nothing'; });
  };
  run.likeOn = async function (uid) {
    await p.keyboard.press('ArrowRight');
    return run.cameTo(uid);
  };
  // Hold the answer of the next like's write once the store has it, until
  // `letGo`. The likes after it are written after it, one at a time, and wait
  // for it too.
  run.holdNextAnswer = function () {
    return p.evaluate(function () {
      const store = window.ZC.store;
      const held = { recordSwipe: store.recordSwipe, release: null };
      window.__zcAnswer = held;
      store.recordSwipe = function () {
        store.recordSwipe = held.recordSwipe;
        return held.recordSwipe.apply(store, arguments).then(function (answer) {
          return new Promise(function (resolve) { held.release = resolve; }).then(function () { return answer; });
        });
      };
    });
  };
  run.answerHeld = function () {
    return becomes(p, function () { return !!window.__zcAnswer.release; });
  };
  run.letGo = function () {
    return p.evaluate(function () {
      const held = window.__zcAnswer;
      if (!held) return;
      window.ZC.store.recordSwipe = held.recordSwipe;
      delete window.__zcAnswer;
      if (held.release) held.release();
    });
  };
  // A press of Like on `uid`, with what the deck said last cleared first, so
  // that a refusal already said is not taken for this press's.
  run.likeAfresh = async function (uid) {
    await p.evaluate(function () { document.getElementById('deck-status').textContent = ''; });
    return run.likeOn(uid);
  };
  // The same for Super, and whether what the deck shows says the day's super
  // likes are used up.
  run.superAfresh = async function (uid) {
    await p.evaluate(function () { document.getElementById('deck-status').textContent = ''; });
    await p.keyboard.press('ArrowUp');
    return p.waitForFunction(function (was) {
      if (/Super like unavailable/.test(document.getElementById('deck-status').textContent || '')) return 'refused';
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !card || card.dataset.uid !== was ? 'taken' : false;
    }, uid, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); }, function () { return 'nothing'; });
  };
  run.superUsedUp = function (shown) {
    return /unavailable/i.test(shown.said) ||
      shown.toasts.some(function (text) { return /all your super likes/.test(text); });
  };
  // Hold every like's write before it reaches the store, its hold sent and its
  // like neither stored nor counted, until `writeGoes` lets the oldest through
  // (holding its answer once the store has stored and counted it, when asked
  // to), `writeFails` rejects it, as a connection dropped before the store
  // had it does, or `writeStoredButFails` lets it through and then rejects
  // it, as a connection dropped once the store had it and before its answer
  // came back does. The deck writes one swipe at a time, so each write is
  // asked for only once the one before it has been answered.
  run.holdWrites = function () {
    return p.evaluate(function () {
      const store = window.ZC.store;
      const held = { recordSwipe: store.recordSwipe, waiting: [], asked: 0, answer: null };
      window.__zcWrites = held;
      store.recordSwipe = function () {
        const args = arguments;
        held.asked += 1;
        return new Promise(function (resolve, reject) {
          held.waiting.push({ go: resolve, fail: reject });
        }).then(function (holdAnswer) {
          return held.recordSwipe.apply(store, args).then(function (answer) {
            if (holdAnswer === 'lost') throw new Error('e2e: the connection dropped before the answer came back');
            if (!holdAnswer) return answer;
            return new Promise(function (resolve) { held.answer = function () { resolve(answer); }; });
          });
        });
      };
    });
  };
  // Whether the deck has asked for `count` writes, within five seconds.
  run.writesAsked = function (count) {
    return becomes(p, function (n) { return window.__zcWrites.asked >= n; }, count);
  };
  run.writeGoes = function (holdAnswer) {
    return p.evaluate(function (keep) {
      const write = window.__zcWrites.waiting.shift();
      if (write) write.go(keep);
      return !!write;
    }, !!holdAnswer);
  };
  run.writeFails = function () {
    return p.evaluate(function () {
      const write = window.__zcWrites.waiting.shift();
      if (write) write.fail(new Error('e2e: the connection dropped before the store had the swipe'));
      return !!write;
    });
  };
  run.writeStoredButFails = function () {
    return p.evaluate(function () {
      const write = window.__zcWrites.waiting.shift();
      if (write) write.go('lost');
      return !!write;
    });
  };
  run.writeAnswerHeld = function () {
    return becomes(p, function () { return !!window.__zcWrites.answer; });
  };
  // Every write held let through, any answer held let go, and the store's own
  // recordSwipe put back.
  run.writesFree = function () {
    return p.evaluate(function () {
      const held = window.__zcWrites;
      if (!held) return;
      window.ZC.store.recordSwipe = held.recordSwipe;
      delete window.__zcWrites;
      held.waiting.splice(0).forEach(function (write) { write.go(false); });
      if (held.answer) held.answer();
    });
  };
  // Make the deck's next budget check (`holdNextCheck`) or its next full read
  // of the budgets (`holdNextRead`) wait before the store answers it, until
  // `checkGoes` or `readGoes`, or reject its next so many full reads
  // (`failReads`), as a read the connection dropped under is. Every other
  // read goes straight to the store.
  run.holdReads = function () {
    return p.evaluate(function () {
      const store = window.ZC.store;
      const held = {
        canSpend: store.canSpend, canSpendAll: store.canSpendAll, check: null, read: null, nextCheck: false, nextRead: false,
        failing: 0, failed: 0
      };
      window.__zcReads = held;
      store.canSpend = function () {
        const args = arguments;
        if (!held.nextCheck) return held.canSpend.apply(store, args);
        held.nextCheck = false;
        return new Promise(function (resolve) { held.check = resolve; })
          .then(function () { return held.canSpend.apply(store, args); });
      };
      store.canSpendAll = function () {
        const args = arguments;
        if (held.failing > 0) {
          held.failing -= 1;
          held.failed += 1;
          return Promise.reject(new Error('e2e: the connection dropped before the budgets were read'));
        }
        if (!held.nextRead) return held.canSpendAll.apply(store, args);
        held.nextRead = false;
        return new Promise(function (resolve) { held.read = resolve; })
          .then(function () { return held.canSpendAll.apply(store, args); });
      };
    });
  };
  run.holdNextCheck = function () {
    return p.evaluate(function () { window.__zcReads.nextCheck = true; });
  };
  run.holdNextRead = function () {
    return p.evaluate(function () { window.__zcReads.nextRead = true; });
  };
  run.failReads = function (count) {
    return p.evaluate(function (n) { window.__zcReads.failing = n; }, count);
  };
  // How many full reads have been rejected so far.
  run.readsFailed = function () {
    return p.evaluate(function () { return window.__zcReads ? window.__zcReads.failed : 0; });
  };
  // Whether the check, or the read, held is waiting, within five seconds.
  run.checkHeld = function () {
    return becomes(p, function () { return !!window.__zcReads.check; });
  };
  run.readHeld = function () {
    return becomes(p, function () { return !!window.__zcReads.read; });
  };
  run.checkGoes = function () {
    return p.evaluate(function () {
      const held = window.__zcReads;
      const go = held.check;
      held.check = null;
      if (go) go();
      return !!go;
    });
  };
  run.readGoes = function () {
    return p.evaluate(function () {
      const held = window.__zcReads;
      const go = held.read;
      held.read = null;
      if (go) go();
      return !!go;
    });
  };
  // Whether the deck asks for `count` writes within `ms`.
  run.writesAskedWithin = function (count, ms) {
    return p.waitForFunction(function (n) { return window.__zcWrites.asked >= n; }, count, { timeout: ms })
      .then(function () { return true; }, function () { return false; });
  };
  // Any check or read held let go, and the store's own put back.
  run.readsFree = function () {
    return p.evaluate(function () {
      const held = window.__zcReads;
      if (!held) return;
      window.ZC.store.canSpend = held.canSpend;
      window.ZC.store.canSpendAll = held.canSpendAll;
      delete window.__zcReads;
      if (held.check) held.check();
      if (held.read) held.read();
    });
  };
  // A swipe made in another tab of the account, straight to the store, a like
  // or a super like counted as the store counts any: the likes stored after
  // it.
  run.swipedElsewhere = function (uid, action) {
    return p.evaluate(function (args) {
      const store = window.ZC.store;
      const record = window.__zcWrites ? window.__zcWrites.recordSwipe : store.recordSwipe;
      const count = args.action === 'like' ? 'likes' : args.action === 'super' ? 'superLikes' : null;
      return record.call(store, args.me, args.uid, args.action, { count: count })
        .then(function () { return store.getUsage(args.me); })
        .then(function (usage) { return usage.likes; });
    }, { me: me, uid: uid, action: action });
  };
  // A like spent on another device of the account, the store's own count
  // moved: the likes stored after it.
  run.spentElsewhere = function () {
    return p.evaluate(function (uid) {
      return window.ZC.store.bumpUsage(uid, 'likes', 1).then(function (usage) { return usage.likes; });
    }, me);
  };
  // The day's likes as stored, and the day's super likes.
  run.likesStored = function () {
    return p.evaluate(function (uid) {
      return window.ZC.store.getUsage(uid).then(function (usage) { return usage.likes; });
    }, me);
  };
  run.superLikesStored = function () {
    return p.evaluate(function (uid) {
      return window.ZC.store.getUsage(uid).then(function (usage) { return usage.superLikes; });
    }, me);
  };
  // The day's likes as stored, once every like on `uids` is, so the count has
  // moved as far as it will.
  run.endedAt = async function (uids) {
    for (const uid of uids) await storedAction(p, me, uid);
    return run.likesStored();
  };
  return run;
}

module.exports = {
  title: 'Deck, scoring and keyboard',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;

    await page.goto(ctx.base + '/swipe.html', { waitUntil: 'domcontentloaded' });
    // The button ships with .hidden, and decorateLanding takes it off only
    // where a demo session is possible.
    const offered = await reached(page, '[data-cta="demo"]:not(.hidden)', 'visible');
    const cta = await page.evaluate(function () {
      const button = document.querySelector('[data-cta="demo"]');
      if (!button) return 'no demo button on the page';
      return '"' + button.textContent.trim() + '"' + (button.classList.contains('hidden') ? ', still hidden' : '');
    });
    // Everything after this starts from that button.
    if (!t.check('landing offers the demo sign-in', offered, cta)) return;

    await page.click('[data-cta="demo"]');
    await page.waitForURL(h.pageUrl('dashboard'));
    await page.waitForSelector('#deck-stack .swipe-card');

    const card = await page.evaluate(function () {
      const top = document.querySelector('#deck-stack .swipe-card');
      const score = top.querySelector('.match-score-value');
      return {
        name: (top.querySelector('.swipe-name') || {}).textContent || '',
        score: score ? score.textContent.trim() : null,
        reasons: top.querySelectorAll('.reason').length,
        usage: (document.getElementById('usage-hint') || {}).textContent || ''
      };
    });
    t.check('demo sign-in reaches the dashboard with a card', card.name.trim().length > 0, card.name.trim());
    t.check('the card carries a match score', /^\d{1,3}$/.test(String(card.score)), 'score=' + card.score);
    t.check('the card explains itself with reasons', card.reasons > 0, 'reasons=' + card.reasons);
    t.check('the usage hint names the daily like budget', /likes/i.test(card.usage), card.usage.trim());

    /* ---- right-to-left words on the deck ---- */

    // A name and a bio took the page's left-to-right, on the card and in "Why
    // this card, in full", and one written right to left was laid out in that
    // order: "נועה ל." had its period drawn first, at the right edge where its
    // reader starts, and "אני אוהבת jazz וגם קפה!" ("I love jazz and coffee!")
    // read from its "!" and its last clause. A card under 460px tall drops its
    // bio, and the panel is then the deck's only place for it. Each word's
    // place is measured and read from the right (harness.drawnAsWritten).
    // Everybody the deck could show is given that name and that bio through
    // the store, so whoever comes out on top has them; in a session of its
    // own, because a bio counts towards the ranking.
    const RTL_TEXT = 'אני אוהבת jazz וגם קפה!';
    const RTL_NAME = 'נועה ל.';
    // And a bio typed as two lines, one in each direction. The bio box is a
    // textarea and the line break is stored, but the card and the panel drew
    // the bio as one paragraph, in the direction its first line gave the
    // whole of it: under "שלום!", "See you at the cafe, ok?" had its "?"
    // first, and under "Hi, I am Noa!" the Hebrew line read from its last
    // clause. Each line is read from the side its own first letter starts it
    // on.
    const TWO_LINE_BIOS = ['שלום!\nSee you at the cafe, ok?', 'Hi, I am Noa!\n' + RTL_TEXT];
    // And a name written left to right, the way the seed writes its names,
    // is drawn as before, its period at its end. The checks of right-to-left
    // words hold only that half: with dir="rtl" in place of "auto" on the
    // card's name and the panel's, they still passed, and "Maya O." read
    // ". Maya O" from the left, its period first. It is given to everyone
    // the deck could show first, and read from the left.
    const LTR_NAME = 'Maya O.';
    // The card has to be tall enough to carry its bio, which it drops under
    // 460px, and the deck's card is sized to leave the buttons and the hint
    // line on screen: 387px tall at 1280x800, where it was 512px and ran the
    // buttons off the bottom edge. So this session's window is at least 900px
    // tall, which leaves a laptop's card 487px; the phone's is 496px as it is.
    const rtlDeck = await h.openSession(page.context().browser(),
      Object.assign({}, ctx.viewport, { height: Math.max(ctx.viewport.height, 900) }));
    const rtlRead = { twoLines: [] };
    try {
      const p = rtlDeck.page;
      await h.signIn(p, ctx.base);
      const top = '#deck-stack .swipe-card:not([data-exiting])';
      await p.evaluate(function (name) {
        const store = window.ZC.store;
        return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
          return Promise.all(list.map(function (doc) { return store.updateUser(doc.uid, { displayName: name }); }));
        });
      }, LTR_NAME);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
      rtlRead.ltrName = await h.drawnAsWritten(p, top + ' .swipe-name', LTR_NAME);
      await p.click('#btn-info');
      await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
      rtlRead.ltrFullName = await h.drawnAsWritten(p, '#details-body strong', LTR_NAME);
      await p.evaluate(function (want) {
        const store = window.ZC.store;
        return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
          return Promise.all(list.map(function (doc) {
            return store.updateUser(doc.uid, { displayName: want.name, profile: { bio: want.bio } });
          }));
        });
      }, { name: RTL_NAME, bio: RTL_TEXT });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#deck-stack .swipe-card .swipe-bio', { state: 'attached', timeout: 5000 });
      rtlRead.name = await h.drawnAsWritten(p, top + ' .swipe-name', RTL_NAME);
      rtlRead.bio = await h.drawnAsWritten(p, top + ' .swipe-bio', RTL_TEXT);
      await p.click('#btn-info');
      await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
      await p.evaluate(function (want) {
        const bio = Array.prototype.filter.call(document.querySelectorAll('#details-body p'),
          function (node) { return node.textContent === want; })[0];
        if (bio) bio.dataset.zcRtl = '1';
      }, RTL_TEXT);
      rtlRead.fullName = await h.drawnAsWritten(p, '#details-body strong', RTL_NAME);
      rtlRead.fullBio = await h.drawnAsWritten(p, '#details-body [data-zc-rtl="1"]', RTL_TEXT);
      for (let i = 0; i < TWO_LINE_BIOS.length; i += 1) {
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
            return Promise.all(list.map(function (doc) { return store.updateUser(doc.uid, { profile: { bio: want } }); }));
          });
        }, TWO_LINE_BIOS[i]);
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-bio', { state: 'attached', timeout: 5000 });
        const lines = { card: await h.drawnAsWritten(p, top + ' .swipe-bio', TWO_LINE_BIOS[i]) };
        await p.click('#btn-info');
        await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
        await p.evaluate(function (want) {
          const bio = Array.prototype.filter.call(document.querySelectorAll('#details-body p'),
            function (node) { return node.textContent === want; })[0];
          if (bio) bio.dataset.zcLines = '1';
        }, TWO_LINE_BIOS[i]);
        lines.full = await h.drawnAsWritten(p, '#details-body [data-zc-lines="1"]', TWO_LINE_BIOS[i]);
        rtlRead.twoLines.push(lines);
      }
      // A like on a card passed elsewhere is told "You had already said no
      // to <name> — that decision stands", and the toast quoted the name with
      // nothing around it: "נועה ל." had its period drawn first, at its
      // right, where its reader starts, at 390x844 and at 1280x800. The pass
      // is stored through the store, as in the check of a card decided
      // somewhere else below, and the toast is read with the name in its
      // place (harness.quotedAsWritten). Its reads have an error slot of their
      // own.
      try {
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
        await p.evaluate(function () {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return window.ZC.store.recordSwipe(window.ZC.auth.current.uid, card.dataset.uid, 'pass');
        });
        await p.keyboard.press('ArrowRight');
        const told = await p.waitForFunction(function () {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast'), function (node) {
            if (node.textContent.indexOf('had already') === -1) return false;
            node.dataset.zcSaid = 'stands';
            return true;
          });
        }, null, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        rtlRead.stands = told ? await h.quotedAsWritten(p, '.toast-host .toast[data-zc-said="stands"]', RTL_NAME) : null;
      } catch (err) {
        // Its own check says so, and the others are left to their own reads.
        rtlRead.standsError = String(err && err.message || err).split('\n')[0];
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      rtlRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await rtlDeck.context.close();
    }
    const readsAsTyped = function (drawn) { return !!drawn && drawn.ok; };
    const shown = function (drawn) {
      return drawn && drawn.read.length ? JSON.stringify(drawn.read.join(' / ')) : 'not drawn';
    };
    t.check('right-to-left words are drawn in their own direction on the deck: a name and a bio on the card and in "Why this card, in full"',
      readsAsTyped(rtlRead.name) && readsAsTyped(rtlRead.bio) && readsAsTyped(rtlRead.fullName) &&
        readsAsTyped(rtlRead.fullBio) && rtlDeck.errors.length === 0,
      'read from the right: card ' + shown(rtlRead.name) + ', ' + shown(rtlRead.bio) +
        '; in full ' + shown(rtlRead.fullName) + ', ' + shown(rtlRead.fullBio) +
        (rtlRead.error ? '; ' + rtlRead.error : '') + (rtlDeck.errors.length ? '; ' + rtlDeck.errors[0] : ''));
    const linesShown = function (drawn) {
      return drawn && drawn.read.length ? JSON.stringify(drawn.read) : 'not drawn';
    };
    t.check('and a bio typed as two lines, one in each direction, has each line drawn in its own direction, on the card and in "Why this card, in full"',
      rtlRead.twoLines.length === TWO_LINE_BIOS.length && rtlRead.twoLines.every(function (lines) {
        return readsAsTyped(lines.card) && readsAsTyped(lines.full);
      }) && rtlDeck.errors.length === 0,
      'each line read from its own side: ' + rtlRead.twoLines.map(function (lines) {
        return 'card ' + linesShown(lines.card) + ', in full ' + linesShown(lines.full);
      }).join('; ') + (rtlRead.error ? '; ' + rtlRead.error : ''));
    t.check('and a name written left to right is drawn as before, its period at its end, on the card and in "Why this card, in full"',
      readsAsTyped(rtlRead.ltrName) && readsAsTyped(rtlRead.ltrFullName) && rtlDeck.errors.length === 0,
      'read from the left: card ' + shown(rtlRead.ltrName) + ', in full ' + shown(rtlRead.ltrFullName) +
        (rtlRead.error ? '; ' + rtlRead.error : ''));
    const stands = rtlRead.stands;
    t.check('and the toast that says a decision on record stands draws a name written right to left in its own direction',
      !rtlRead.error && !rtlRead.standsError && readsAsTyped(stands) && rtlDeck.errors.length === 0,
      (rtlRead.error || rtlRead.standsError ? (rtlRead.error || rtlRead.standsError) + '; ' : '') +
        (stands ? (stands.ok ? 'read ' : 'NOT ') + JSON.stringify(stands.read) +
          (stands.ok ? '' : ' in ' + JSON.stringify(stands.lines.join(' / '))) : 'not drawn'));

    // "Why this card, in full" ends with a line of facts, and one of them
    // quotes the location label the other person wrote: "Based in …". With
    // nothing around it the label took the sentence's left-to-right, and
    // "תל אביב, Israel" read "Israel , תל אביב" from the right, where its
    // reader starts. The label is read as quoted, in its place in the line
    // (harness.quotedAsWritten), and an English one with a period at its
    // end, "Washington, D.C.", from the left as written, so a right-to-left
    // isolate in place of the first strong one fails too. Everybody the deck
    // could show is given each label in turn, their coordinates kept, in a
    // session of its own, as the checks above have theirs.
    const LABELS = ['תל אביב, Israel', 'Washington, D.C.'];
    const labelDeck = await h.openSession(page.context().browser(), ctx.viewport);
    const labelRead = [];
    let labelError = null;
    // The top card's own pill for the label, which holds nothing else, took
    // the page's left-to-right too, and read "Israel , תל אביב" from the
    // right, at 390x844 and at 1280x800. It is read on its own
    // (harness.drawnAsWritten) once each label is on the card, before the
    // panel opens, the English one from the left, so dir="rtl" in place of
    // "auto" fails as well. Its reads have an error slot of their own.
    const pillRead = [];
    let pillError = null;
    // And the pill for their pronouns, which holds nothing else either.
    // Written right to left first and then in English, "היא / she" took the
    // page's left-to-right and read "she / היא" from the right, at 390x844
    // and at 1280x800; pronouns in one script, "היא/שלה", read the same from
    // either side. Everybody the deck could show is given "היא / she" with
    // the Hebrew label and "she / היא" with the English one, and the top
    // card's pill is read on its own (harness.drawnAsWritten), the second
    // from the left, so dir="rtl" in place of "auto" fails as well. Its reads
    // have an error slot of their own.
    const PRONOUNS = ['היא / she', 'she / היא'];
    const pronounsRead = [];
    let pronounsError = null;
    try {
      const p = labelDeck.page;
      await h.signIn(p, ctx.base);
      for (let i = 0; i < LABELS.length; i += 1) {
        const label = LABELS[i];
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
            return Promise.all(list.map(function (doc) {
              const at = doc.profile && doc.profile.location;
              if (!at || typeof at.lat !== 'number') return null;
              return store.updateUser(doc.uid, { profile: { location: { label: want, lat: at.lat, lng: at.lng } } });
            }));
          });
        }, label);
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
            return Promise.all(list.map(function (doc) { return store.updateUser(doc.uid, { profile: { pronouns: want } }); }));
          });
        }, PRONOUNS[i]);
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
        try {
          const tagged = await p.evaluate(function (want) {
            const pill = Array.prototype.filter.call(
              document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting]) .pill'),
              function (node) { return node.textContent === want.text; })[0];
            if (pill) pill.dataset.zcPronouns = want.tag;
            return !!pill;
          }, { text: PRONOUNS[i], tag: String(i) });
          pronounsRead.push(tagged ? await h.drawnAsWritten(p, '#deck-stack [data-zc-pronouns="' + i + '"]', PRONOUNS[i]) : null);
        } catch (err) {
          // Its own check says so, and the others are left to their own reads.
          pronounsError = pronounsError || String(err && err.message || err).split('\n')[0];
        }
        try {
          const tagged = await p.evaluate(function (want) {
            const pill = Array.prototype.filter.call(
              document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting]) .pill'),
              function (node) { return node.textContent === want; })[0];
            if (pill) pill.dataset.zcPlace = '1';
            return !!pill;
          }, label);
          pillRead.push(tagged ? await h.drawnAsWritten(p, '#deck-stack [data-zc-place="1"]', label) : null);
        } catch (err) {
          // Its own check says so, and the panel's is left to its own reads.
          pillError = pillError || String(err && err.message || err).split('\n')[0];
        }
        await p.click('#btn-info');
        await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
        await p.evaluate(function () {
          const facts = Array.prototype.filter.call(document.querySelectorAll('#details-body p'), function (node) {
            return node.textContent.indexOf('Based in ') !== -1;
          })[0];
          if (facts) facts.dataset.zcFacts = '1';
        });
        labelRead.push(await h.quotedAsWritten(p, '#details-body [data-zc-facts="1"]', label));
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      labelError = String(err && err.message || err).split('\n')[0];
    } finally {
      await labelDeck.context.close();
    }
    t.check('and "Based in" in "Why this card, in full" draws the location label in its own direction, in its place: a Hebrew one read from the right, an English one from the left',
      !labelError && labelRead.length === LABELS.length && labelRead.every(readsAsTyped) && labelDeck.errors.length === 0,
      (labelError ? labelError + '; ' : '') + (labelDeck.errors.length ? labelDeck.errors[0] + '; ' : '') +
        labelRead.map(function (drawn) {
          return (drawn.ok ? '' : 'NOT ') + JSON.stringify(drawn.read) + ' in ' + JSON.stringify(drawn.lines.join(' / '));
        }).join(', '));
    t.check('and the top card\'s pill draws the location label in its own direction: a Hebrew one read from the right, an English one from the left',
      !labelError && !pillError && pillRead.length === LABELS.length && pillRead.every(readsAsTyped) &&
        labelDeck.errors.length === 0,
      (labelError || pillError ? (labelError || pillError) + '; ' : '') +
        (labelDeck.errors.length ? labelDeck.errors[0] + '; ' : '') +
        pillRead.map(function (drawn, i) {
          return (readsAsTyped(drawn) ? '' : 'NOT ') + shown(drawn) + (i ? ' from the left' : ' from the right');
        }).join(', '));
    t.check('and the top card\'s pill draws the pronouns in their own direction: written right to left first, read from the right, and left to right first, from the left',
      !labelError && !pronounsError && pronounsRead.length === PRONOUNS.length && pronounsRead.every(readsAsTyped) &&
        labelDeck.errors.length === 0,
      (labelError || pronounsError ? (labelError || pronounsError) + '; ' : '') +
        (labelDeck.errors.length ? labelDeck.errors[0] + '; ' : '') +
        pronounsRead.map(function (drawn, i) {
          return (readsAsTyped(drawn) ? '' : 'NOT ') + shown(drawn) + (i ? ' from the left' : ' from the right');
        }).join(', '));

    // Pronouns and a place that show nothing (ZC.util.visibleText) get no
    // pill on the card and no "Based in" in "Why this card, in full". With
    // everybody the deck could show given U+001F alone as both, which the
    // store reads as a space, the top card drew two pills 26px wide holding
    // the space, and the panel's line of facts read "4 km away · Based in  ·
    // Active 3h ago", at 390x844 and at 1280x800; U+200F alone, which the
    // store keeps, drew the same with the mark in them. Each is written
    // straight into the demo store, past the app's own saves, as another
    // account's client can store it, in a session of its own, and the top
    // card's pills and the panel's lines are read.
    const BLANK_FACTS = [['U+001F', '\u001F'], ['U+200F', '\u200F']];
    const blankFacts = [];
    let blankFactsError = null;
    const factsDeck = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = factsDeck.page;
      await h.signIn(p, ctx.base);
      for (const blank of BLANK_FACTS) {
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
            const users = JSON.parse(localStorage.getItem(store.KEYS.users));
            list.forEach(function (doc) {
              const profile = users[doc.uid].profile;
              profile.pronouns = want;
              if (profile.location) profile.location.label = want;
            });
            localStorage.setItem(store.KEYS.users, JSON.stringify(users));
          });
        }, blank[1]);
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
        const pills = await p.evaluate(function () {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return Array.prototype.map.call(card.querySelectorAll('.swipe-meta .pill'), function (pill) { return pill.textContent; });
        });
        await p.click('#btn-info');
        await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
        const facts = await p.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('#details-body p'), function (node) { return node.textContent; })
            .filter(function (text) { return / · |Based in /.test(text); });
        });
        await p.click('#btn-info');
        blankFacts.push({ label: blank[0], pills: pills, facts: facts });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      blankFactsError = String(err && err.message || err).split('\n')[0];
    } finally {
      await factsDeck.context.close();
    }
    // Nothing to see: what is left without separators, marks and white space.
    const showsNothing = function (text) { return !String(text).replace(/[\u0000-\u001F\u200E\u200F]/g, '').trim(); };
    const leftOut = function (one) {
      return one.pills.filter(showsNothing).length === 0 &&
        one.facts.every(function (line) { return line.indexOf('Based in ') === -1; });
    };
    t.check('and pronouns and a place that show nothing, U+001F alone or U+200F alone, get no pill on the top card and no "Based in" in "Why this card, in full"',
      !blankFactsError && blankFacts.length === BLANK_FACTS.length && blankFacts.every(leftOut) && factsDeck.errors.length === 0,
      (blankFactsError ? blankFactsError + '; ' : '') + (factsDeck.errors.length ? factsDeck.errors[0] + '; ' : '') +
        blankFacts.map(function (one) {
          const shownLine = function (text) {
            return JSON.stringify(String(text).replace(/[\u0000-\u001F\u200E\u200F\u2066-\u2069]/g, function (ch) {
              return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '>';
            }));
          };
          const basedIn = one.facts.filter(function (line) { return line.indexOf('Based in ') !== -1; }).map(shownLine);
          return (leftOut(one) ? '' : 'NOT ') + one.label + ': ' + one.pills.filter(showsNothing).length + ' empty pill(s)' +
            (basedIn.length ? ', ' + basedIn.join(' ') : '');
        }).join('; '));

    // A name that shows nothing is named "Someone" on the card, as an empty
    // one is (nameOf in js/dashboard.js). With everybody the deck could show
    // given two U+200F, which the store keeps, the top card's name was drawn
    // 0px wide, at 390x844 and at 1280x800, and its label read ", 29. 60%
    // match", and two U+200B did the same. Each name is written straight
    // into the demo store, past the app's own saves, as another account's
    // client can store it, in a session of its own, and the top card's name
    // and the start of its label are read.
    const BLANK_CARD_NAMES = [['two U+200F', '\u200F\u200F'], ['two U+200B', '\u200B\u200B']];
    const blankCards = [];
    let blankCardError = null;
    const blankDeck = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = blankDeck.page;
      await h.signIn(p, ctx.base);
      for (const blank of BLANK_CARD_NAMES) {
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
            const users = JSON.parse(localStorage.getItem(store.KEYS.users));
            list.forEach(function (doc) { users[doc.uid].displayName = want; });
            localStorage.setItem(store.KEYS.users, JSON.stringify(users));
          });
        }, blank[1]);
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
        blankCards.push(Object.assign({ label: blank[0] }, await p.evaluate(function () {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return { name: card.querySelector('.swipe-name span').textContent, ariaLabel: card.getAttribute('aria-label') };
        })));
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      blankCardError = String(err && err.message || err).split('\n')[0];
    } finally {
      await blankDeck.context.close();
    }
    const namedSomeone = function (one) { return one.name === 'Someone' && /^Someone, \d+\. /.test(one.ariaLabel || ''); };
    t.check('a name that shows nothing, two marks or two zero-width spaces, is named "Someone" on the top card and in its label',
      !blankCardError && blankCards.length === BLANK_CARD_NAMES.length && blankCards.every(namedSomeone) &&
        blankDeck.errors.length === 0,
      (blankCardError ? blankCardError + '; ' : '') + (blankDeck.errors.length ? blankDeck.errors[0] + '; ' : '') +
        blankCards.map(function (one) {
          const shownName = function (text) {
            return JSON.stringify(String(text).replace(/[\u200B-\u200F]/g, function (ch) {
              return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase() + '>';
            }));
          };
          return (namedSomeone(one) ? '' : 'NOT ') + one.label + ': ' + shownName(one.name) + ', label ' +
            shownName(String(one.ariaLabel).split('.')[0]);
        }).join('; '));

    /* ---- the like count drops as the card leaves, not when the write lands ---- */

    // `remainingOf` subtracts the holds in `reserved`, one of which `commit`
    // makes the moment a swipe is committed, so the hint can drop before the
    // write has landed — which is what `updateUsageHint`'s comment claims.
    // Nothing on the committed path repainted it, so the number sat at its old
    // value until `persistSwipe` finished and `refreshBudgets` came back. Read
    // synchronously right after the key, with no wait: a check that polled
    // would be satisfied by the late repaint this exists to stop relying on.
    // The write is slowed to two seconds first, and that is what makes this a
    // check rather than decoration. The counter is read once the deck has
    // advanced, and in demo mode the write lands before that — so the late
    // repaint through `refreshBudgets` produced the same number, and a first
    // version of this check passed against a build with the fix removed.
    // With `recordSwipe` held open, the only thing that can have moved the
    // counter is the reservation.
    await page.evaluate(function () {
      const store = window.ZC.store;
      const real = store.recordSwipe.bind(store);
      window.__zcRealRecordSwipe = store.recordSwipe;
      store.recordSwipe = function () {
        const args = arguments;
        return new Promise(function (resolve) { window.setTimeout(resolve, 2000); })
          .then(function () { return real.apply(null, args); });
      };
    });

    const readLikes = function () {
      return page.evaluate(function () {
        const m = /(\d+) of (\d+) likes left/.exec(document.getElementById('usage-hint').textContent || '');
        return m ? Number(m[1]) : null;
      });
    };
    const likesBefore = await readLikes();
    const liked = await topCard(page);
    // Pressed directly rather than through `pressDeckKey`, whose wait throws
    // when the deck does not move. That throw came before every check that
    // names a key, so an ArrowRight that did nothing, or a keyboard handler
    // that ignored every key, was reported only as "spec ran to completion".
    // Measured, both.
    await page.keyboard.press('ArrowRight');
    const moved = await movedOff(page, liked.uid);
    const likesAfter = await readLikes();
    await h.closeBurst(page);

    t.check('a like drops the counter under the deck immediately, not when the write lands',
      moved && likesBefore !== null && likesAfter === likesBefore - 1,
      moved
        ? likesBefore + ' -> ' + likesAfter + ' likes left, with the swipe write still in ' +
          'flight — only the reservation can have moved it'
        : 'ArrowRight left ' + (liked.name || 'no card') + ' on top; ' +
          likesBefore + ' -> ' + likesAfter + ' likes left');

    // Put it back, and let the held write finish: everything after this drives the
    // deck at its ordinary speed, and a store left wrapped times the rest out.
    await page.evaluate(function () {
      window.ZC.store.recordSwipe = window.__zcRealRecordSwipe;
    });
    await page.waitForTimeout(2200);

    /* ---- keyboard swipes advance the deck ---- */
    // A right or up swipe onto someone who already liked you raises the match
    // overlay, which then owns the keyboard — so each step clears it first,
    // BEFORE its key. The held like above is one of those on this seed: its
    // overlay goes up during the wait just before this loop, and a key pressed
    // under it does nothing.
    //
    // Not pressed through `pressDeckKey`, whose wait — "a match overlay is up,
    // or the top card changed" — was this check's entire condition, so the
    // check could only print PASS, and that leftover overlay satisfied it before
    // the key had done anything. Measured: "ArrowLeft advances the deck" passed,
    // as "Theo L.25 -> match overlay", against a build whose ArrowLeft did
    // nothing, and the whole spec stayed green with ArrowLeft liking instead of
    // passing. So each key is checked by what it leaves behind: its own
    // decision stored against the card that was on top, and another card there.
    const me = await page.evaluate(function () { return window.ZC.auth.current.uid; });
    const decisions = { ArrowLeft: 'pass', ArrowUp: 'super', ArrowRight: 'like' };
    const words = { pass: 'a pass', super: 'a super like', like: 'a like' };
    for (const key of ['ArrowLeft', 'ArrowUp', 'ArrowRight']) {
      await h.closeBurst(page);
      const before = await topCard(page);
      await page.keyboard.press(key);
      // A swipe is written after its card has gone, so the store is looked at
      // until the deadline, and "nothing stored" is an answer the check
      // reports rather than a throw.
      const stored = await storedAction(page, me, before.uid);
      const after = await topCard(page);
      const burst = (await page.locator('.match-burst').count()) > 0;
      t.check(key + ' advances the deck with ' + words[decisions[key]],
        before.uid !== '' && stored === decisions[key] && after.uid !== before.uid,
        (before.name || 'no card') + ' -> ' + (after.name || 'no card') + (burst ? ' and a match overlay' : '') +
        ', stored for ' + (before.name || 'nobody') + ': ' + (stored || 'nothing'));
    }
    await h.closeBurst(page);

    /* ---- one press, one swipe ---- */

    // Holding a key down makes the operating system send its keydown again,
    // many times a second, each time with `repeat` set; Playwright's
    // keyboard.down on a key that is already down sends exactly that. The deck
    // used to take each repeat as a fresh swipe whenever it was free to: a
    // held ← passed one profile per repeat, faster than anybody could see
    // them, and a held → went on spending likes, neither of which the free
    // plan can rewind. A held Enter on one of the deck's buttons did the same
    // by another road, because Chromium clicks a focused button again on
    // every repeated Enter. A pass is what is held here because it never
    // waits on the store, so every repeat the deck acted on is a card gone by
    // the time the key comes up. The repeats the page saw are counted, so that a
    // Playwright that stopped sending them could not pass this by sending
    // nothing.
    const liveUids = function () {
      return page.evaluate(function () {
        return Array.prototype.map.call(
          document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
          function (node) { return node.dataset.uid || ''; });
      });
    };
    const holdKey = async function (key) {
      await page.evaluate(function () {
        window.__zcRepeats = 0;
        if (window.__zcRepeatCounter) return;
        window.__zcRepeatCounter = function (event) { if (event.repeat) window.__zcRepeats += 1; };
        window.addEventListener('keydown', window.__zcRepeatCounter, true);
      });
      await page.keyboard.down(key);
      for (let i = 0; i < 10; i += 1) await page.keyboard.down(key);
      await page.keyboard.up(key);
      return page.evaluate(function () { return window.__zcRepeats; });
    };

    for (const held of [{ key: 'ArrowLeft', on: null, name: 'holding ←' },
      { key: 'Enter', on: '#btn-pass', name: 'holding Enter on the Pass button' }]) {
      if (held.on) await page.focus(held.on);
      const stackBefore = await liveUids();
      const repeats = await holdKey(held.key);
      const stackAfter = await liveUids();
      const decided = stackBefore[0] ? await storedAction(page, me, stackBefore[0]) : null;
      const gone = stackBefore.indexOf(stackAfter[0]);
      t.check(held.name + ' passes one profile, not one for every auto-repeat',
        repeats === 10 && stackBefore.length > 1 && stackAfter[0] === stackBefore[1] && decided === 'pass',
        repeats + ' repeats seen; ' + (gone === -1 ? 'every card in view left' : gone + ' card(s) left') +
          ', stored for the first: ' + (decided || 'nothing'));
    }

    /* ---- a swipe that lands but cannot finish ---- */

    // recordSwipe writes the swipe and then goes looking for a match, so a
    // failure can arrive after the decision is already stored. The deck used to
    // read every failure as "the swipe is not stored" and put the card back —
    // which invites a second, contradictory decision that the store will not
    // record, because a recorded swipe stands.
    await page.evaluate(function () {
      const real = window.ZC.store.recordSwipe;
      window.__zcRealRecordSwipe = real;
      window.ZC.store.recordSwipe = async function () {
        await real.apply(window.ZC.store, arguments);
        const err = new Error('Failed to get document because the client is offline.');
        err.code = 'unavailable';
        err.swipeStored = true;
        throw err;
      };
    });

    const stranded = await h.topCardName(page);

    // Pressed directly rather than through pressDeckKey, which waits for the top
    // card to change: the failure path being tested *puts the card back*, and on
    // the demo store it does so fast enough to win that race — so the helper
    // would time out before any check ran, reporting a regression as "spec ran
    // to completion" rather than as the thing that regressed. It did exactly
    // that the first two times this was written.
    await page.keyboard.press('ArrowLeft');

    // Wait for whichever answer the deck gives — the two differ only in their
    // words, and waiting for one of them turns a regression into a twenty-second
    // selector timeout reported as "spec ran to completion" instead of as the
    // check that means something. Which is what it did, the first time.
    const said = await page.waitForFunction(function () {
      const toasts = Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
        return (node.textContent || '').trim();
      }).filter(function (text) { return /saved|did not save/i.test(text); });
      return toasts.length ? toasts[toasts.length - 1] : null;
    }).then(function (handle) { return handle.jsonValue(); });

    t.check('a swipe that saved is not reported as lost',
      !/did not save/i.test(said) && /saved/i.test(said), said);

    t.check('and the card it was aimed at does not come back',
      (await h.topCardName(page)) !== stranded, stranded + ' -> ' + (await h.topCardName(page)));

    // The deck renders a stack, not one card, so a card put back into the queue
    // would sit behind the top one and resurface on the next advance. The
    // exiting card is excluded rather than waited out: it is still in the DOM
    // while its animation runs, and counting it made this check red for the
    // wrong reason the first time it was written.
    const requeued = await page.evaluate(function (name) {
      return Array.prototype.map.call(
        document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting]) .swipe-name'),
        function (node) { return node.textContent.trim(); }
      );
    }, stranded);
    t.check('nor anywhere else in the stack',
      requeued.indexOf(stranded) === -1, 'stack: ' + JSON.stringify(requeued));

    await page.evaluate(function () {
      window.ZC.store.recordSwipe = window.__zcRealRecordSwipe;
      delete window.__zcRealRecordSwipe;
    });
    await h.closeBurst(page);

    /* ---- a swipe that fails while the next one waits for its budget ---- */

    // A like reads its budget before it takes the card; a pass waits for
    // nothing. So a pass whose write fails can put its card back on top while
    // the like after it is still waiting, and `commit` used to take whatever
    // was on top when the read came back: the card just put back, under the
    // like's name, leaving the liked one on top. Both are held here and let go
    // in that order, so the overlap is the one thing that can happen rather
    // than a race the check usually wins. The failure is shaped like Firestore's
    // offline read at the top of `recordSwipe`: no `swipeStored` mark, so the
    // swipe never landed.
    const putBack = await topCard(page);
    await page.evaluate(function () {
      const store = window.ZC.store;
      const held = { recordSwipe: store.recordSwipe, canSpend: store.canSpend, fail: null, budget: null };
      window.__zcHeld = held;
      store.recordSwipe = function () {
        if (held.fail) return held.recordSwipe.apply(store, arguments);
        return new Promise(function (resolve, reject) {
          held.fail = function () {
            const err = new Error('Failed to get document because the client is offline.');
            err.code = 'unavailable';
            reject(err);
          };
        });
      };
      store.canSpend = function () {
        const args = arguments;
        return new Promise(function (resolve) { held.budget = resolve; })
          .then(function () { return held.canSpend.apply(store, args); });
      };
    });
    await page.keyboard.press('ArrowLeft');
    const passWaiting = await becomes(page, function (was) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !!window.__zcHeld.fail && !!card && card.dataset.uid !== was;
    }, putBack.uid);
    const takenNext = await topCard(page);
    await page.keyboard.press('ArrowRight');
    const likeWaiting = passWaiting && await becomes(page, function () { return !!window.__zcHeld.budget; });
    if (likeWaiting) await page.evaluate(function () { window.__zcHeld.fail(); });
    const backOnTop = likeWaiting && await becomes(page, function (uid) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !!card && card.dataset.uid === uid;
    }, putBack.uid);
    if (likeWaiting) await page.evaluate(function () { window.__zcHeld.budget(); });
    const likedNext = backOnTop ? await storedAction(page, me, takenNext.uid) : null;
    const raced = await page.evaluate(function () {
      const store = window.ZC.store;
      store.recordSwipe = window.__zcHeld.recordSwipe;
      store.canSpend = window.__zcHeld.canSpend;
      delete window.__zcHeld;
      return {
        stack: Array.prototype.map.call(
          document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
          function (card) { return card.dataset.uid; }),
        said: (document.getElementById('deck-status').textContent || '').trim()
      };
    });
    t.check('a swipe that fails while the next one waits for its budget gets its own card back, and the next one takes its own',
      backOnTop && likedNext === 'like' && raced.stack[0] === putBack.uid &&
        raced.stack.indexOf(takenNext.uid) === -1,
      (passWaiting ? '' : 'the pass never reached its write; ') + (likeWaiting ? '' : 'the like never asked for its budget; ') +
      putBack.name + ' failed, ' + takenNext.name + ' stored as ' + (likedNext || 'nothing') +
      '; on top now: ' + raced.stack[0] + ', stack ' + JSON.stringify(raced.stack) + '; said ' + JSON.stringify(raced.said));
    await h.closeBurst(page);

    /* ---- a card decided somewhere else ---- */

    // A recorded decision stands, so `recordSwipe` writes no swipe when the
    // pair already has one: two tabs on one deck, or two devices. The deck has
    // already said "Liked …" by then, and it used to go on to count the like
    // and teach the learning map a like that was never recorded. The pass is
    // stored the way the other tab's deck would store it, through the store,
    // and a pass moves no counter there.
    const elsewhere = await topCard(page);
    const untouched = await page.evaluate(function (args) {
      const store = window.ZC.store;
      return store.recordSwipe(args.me, args.uid, 'pass').then(function () {
        return Promise.all([store.getUsage(args.me), store.getUser(args.me)]);
      }).then(function (got) {
        return {
          likes: got[0].likes,
          learning: JSON.stringify(got[1].learning || null),
          hint: (document.getElementById('usage-hint').textContent || '').trim()
        };
      });
    }, { me: me, uid: elsewhere.uid });
    await page.keyboard.press('ArrowRight');
    const told = await page.waitForFunction(function () {
      const toasts = Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
        return (node.textContent || '').trim();
      }).filter(function (text) { return /already/i.test(text); });
      return toasts.length ? toasts[toasts.length - 1] : null;
    }, null, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); }, function () { return null; });
    // The like is reserved the moment it is pressed, so the counter drops; it
    // has to come back once the store has answered, or the like was spent.
    const restored = await becomes(page, function (hint) {
      return (document.getElementById('usage-hint').textContent || '').trim() === hint;
    }, untouched.hint);
    const afterwards = await page.evaluate(function (args) {
      const store = window.ZC.store;
      return Promise.all([store.getUsage(args.me), store.getUser(args.me), store.getSwipes(args.me)]).then(function (got) {
        return {
          likes: got[0].likes,
          learning: JSON.stringify(got[1].learning || null),
          stored: got[2].filter(function (swipe) { return swipe.to === args.uid; }).map(function (swipe) { return swipe.action; }),
          hint: (document.getElementById('usage-hint').textContent || '').trim(),
          said: (document.getElementById('deck-status').textContent || '').trim()
        };
      });
    }, { me: me, uid: elsewhere.uid });
    // "Said no to", not "passed on": a pass on record can be what an unmatch
    // leaves where the like was, and the store cannot tell the two apart.
    t.check('a like on a card already passed elsewhere says the pass stands, and spends no like and teaches nothing',
      !!told && /^You had already said no to .+ — that decision stands, and this one was not counted\.$/.test(told) &&
        restored && afterwards.likes === untouched.likes &&
        afterwards.learning === untouched.learning && afterwards.stored.join() === 'pass',
      elsewhere.name + ': toast ' + JSON.stringify(told) + ', said ' + JSON.stringify(afterwards.said) +
      ', likes ' + untouched.likes + ' -> ' + afterwards.likes + ', hint ' + JSON.stringify(afterwards.hint) +
      ', learning ' + (afterwards.learning === untouched.learning ? 'unchanged' : 'changed') +
      ', stored ' + JSON.stringify(afterwards.stored));
    await h.closeBurst(page);

    /* ---- a write that landed although the deck was told it had not ---- */

    // Then the deck puts the card back itself, and a retry of the same
    // decision finds that first write on record. It was counted as it was
    // stored, since a like is stored with its count, so the retry counts
    // nothing more and the like is counted once; the retry is taught, and
    // nothing is said about an earlier decision: the earlier decision is this
    // one. (The count used to come after the write, and the failure came back
    // before it, so the retry was the one that counted.) The stub makes the real write and
    // then rejects with no `swipeStored` mark, as a failure before the write
    // would, and puts the real `recordSwipe` back as it does, so the retry
    // goes through the store untouched.
    const retried = await topCard(page);
    const beforeRetry = await page.evaluate(function (me) {
      const store = window.ZC.store;
      const real = store.recordSwipe;
      store.recordSwipe = function () {
        store.recordSwipe = real;
        return real.apply(store, arguments).then(function () {
          const err = new Error('The swipe was not confirmed.');
          err.code = 'unavailable';
          throw err;
        });
      };
      // Every toast already up is marked, so only the ones raised from here on
      // are read: the "already" toast of the check above may still be showing.
      Array.prototype.forEach.call(document.querySelectorAll('.toast'), function (node) {
        node.dataset.zcSeen = '1';
      });
      return Promise.all([store.getUsage(me), store.getUser(me)]).then(function (got) {
        return { likes: got[0].likes, learning: JSON.stringify(got[1].learning || null) };
      });
    }, me);
    await page.keyboard.press('ArrowRight');
    // `persistSwipe` raises its toast straight after putting the card back.
    const cameBack = await becomes(page, function (uid) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const said = Array.prototype.some.call(document.querySelectorAll('.toast:not([data-zc-seen])'), function (node) {
        return /did not save/.test(node.textContent || '');
      });
      return said && !!card && card.dataset.uid === uid;
    }, retried.uid);
    if (cameBack) await page.keyboard.press('ArrowRight');
    // Polled in the page, for the reason `storedAction` gives.
    const counted = await page.evaluate(function (args) {
      const store = window.ZC.store;
      const deadline = Date.now() + 5000;
      function poll() {
        return Promise.all([store.getUsage(args.me), store.getUser(args.me), store.getSwipes(args.me)]).then(function (got) {
          const now = {
            likes: got[0].likes,
            learning: JSON.stringify(got[1].learning || null),
            stored: got[2].filter(function (swipe) { return swipe.to === args.uid; }).map(function (swipe) { return swipe.action; }),
            toasts: Array.prototype.map.call(document.querySelectorAll('.toast:not([data-zc-seen])'), function (node) {
              return (node.textContent || '').trim();
            })
          };
          if ((now.likes === args.likes + 1 && now.learning !== args.learning) || Date.now() > deadline) return now;
          return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
        });
      }
      return poll();
    }, { me: me, uid: retried.uid, likes: beforeRetry.likes, learning: beforeRetry.learning });
    t.check('a retry that finds its own first write on record is counted once and taught, and told of no earlier decision',
      cameBack && counted.likes === beforeRetry.likes + 1 && counted.learning !== beforeRetry.learning &&
        counted.stored.join() === 'like' &&
        !counted.toasts.some(function (text) { return /already/i.test(text); }),
      retried.name + ': ' + (cameBack ? '' : 'the card never came back; ') +
      'likes ' + beforeRetry.likes + ' -> ' + counted.likes +
      ', learning ' + (counted.learning === beforeRetry.learning ? 'unchanged' : 'changed') +
      ', stored ' + JSON.stringify(counted.stored) + ', toasts ' + JSON.stringify(counted.toasts));
    await h.closeBurst(page);

    /* ---- a card decided somewhere else, whose match check then fails ---- */

    // The store answers a pair that already has a decision by running the
    // match check on the decision on record, and when that check failed, its
    // rejection said only that the swipe was stored. So the deck counted the
    // like and taught it, for a swipe that was never recorded, and said
    // "Saved". The like on record is made through the store, as another tab's
    // deck would make it, after a like from the other side, so it is mutual and
    // the check has a match to write; and the match write is refused, the way
    // a full browser storage refuses it, for that like and for the deck's.
    // The deck's toasts are recorded as they are raised rather than read off
    // the page afterwards, because a toast removes itself after a few seconds.
    const decidedThere = await topCard(page);
    const beforeFailed = await page.evaluate(function (args) {
      const store = window.ZC.store;
      const realSetItem = window.Storage.prototype.setItem;
      window.__zcRealSetItem = realSetItem;
      window.Storage.prototype.setItem = function (key, value) {
        if (this === window.localStorage && key === store.KEYS.matches) {
          throw new window.DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        return realSetItem.call(this, key, value);
      };
      return store.recordSwipe(args.uid, args.me, 'like').then(function () {
        return store.recordSwipe(args.me, args.uid, 'like').then(function () {
          return 'resolved';
        }, function (err) {
          return err && err.swipeStored ? 'stored, unchecked' : 'rejected: ' + (err && err.message);
        });
      }).then(function (made) {
        window.__zcToasts = [];
        window.__zcToastWatch = new window.MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              if (node.classList && node.classList.contains('toast')) {
                window.__zcToasts.push((node.textContent || '').trim());
              }
            });
          });
        });
        window.__zcToastWatch.observe(document.body, { childList: true, subtree: true });
        return Promise.all([store.getUsage(args.me), store.getUser(args.me)]).then(function (got) {
          return {
            made: made,
            likes: got[0].likes,
            learning: JSON.stringify(got[1].learning || null),
            hint: (document.getElementById('usage-hint').textContent || '').trim()
          };
        });
      });
    }, { me: me, uid: decidedThere.uid });
    await page.keyboard.press('ArrowRight');
    // The like is reserved the moment it is pressed, so the hint drops; it
    // comes back once the deck's bookkeeping for this swipe has finished.
    const toldThere = await becomes(page, function () {
      return window.__zcToasts.some(function (text) { return /already|saved/i.test(text); });
    });
    const settledThere = await becomes(page, function (hint) {
      return (document.getElementById('usage-hint').textContent || '').trim() === hint;
    }, beforeFailed.hint);
    const afterFailed = await page.evaluate(function (args) {
      const store = window.ZC.store;
      const toasts = window.__zcToasts;
      window.__zcToastWatch.disconnect();
      window.Storage.prototype.setItem = window.__zcRealSetItem;
      delete window.__zcRealSetItem;
      delete window.__zcToastWatch;
      delete window.__zcToasts;
      return Promise.all([store.getUsage(args.me), store.getUser(args.me), store.getSwipes(args.me)]).then(function (got) {
        return {
          toasts: toasts,
          likes: got[0].likes,
          learning: JSON.stringify(got[1].learning || null),
          stored: got[2].filter(function (swipe) { return swipe.to === args.uid; }).map(function (swipe) { return swipe.action; }),
          stack: Array.prototype.map.call(
            document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
            function (card) { return card.dataset.uid; })
        };
      });
    }, { me: me, uid: decidedThere.uid });
    t.check('a like on a card liked elsewhere, whose match check fails, says the like stands, and spends no like and teaches nothing',
      beforeFailed.made === 'stored, unchecked' && toldThere && settledThere &&
        afterFailed.likes === beforeFailed.likes && afterFailed.learning === beforeFailed.learning &&
        afterFailed.stored.join() === 'like' && afterFailed.stack.indexOf(decidedThere.uid) === -1 &&
        afterFailed.toasts.some(function (text) { return /^You had already liked .* that decision stands/.test(text); }) &&
        afterFailed.toasts.some(function (text) { return /^We could not check for a match/.test(text); }) &&
        !afterFailed.toasts.some(function (text) { return /^Saved/.test(text); }),
      'likes ' + beforeFailed.likes + ' -> ' + afterFailed.likes +
      ', learning ' + (afterFailed.learning === beforeFailed.learning ? 'unchanged' : 'changed') +
      ', stored ' + JSON.stringify(afterFailed.stored) +
      (afterFailed.stack.indexOf(decidedThere.uid) === -1 ? '' : ', the card is back in the stack') +
      '; ' + decidedThere.name + ': the like elsewhere ' + beforeFailed.made + '; toasts ' + JSON.stringify(afterFailed.toasts));
    await h.closeBurst(page);

    /* ---- leaving the deck while its likes are still being stored ---- */

    // The deck says "Liked <name>" as the card leaves and stores the swipe
    // behind it, one swipe after another, and nothing held the page while
    // they waited. Round 31 measured a run of five likes at 20 of 25 against
    // the emulators, the nav's Matches link followed straight after the
    // fifth: one like stored, and the next load dealt three of the four it
    // lost back on top. Followed 250 ms after, three were stored, one of
    // them never counted, and the next load offered one more like than the
    // plan allows. Here the store answers within the task that asked, so
    // the writes are held instead, as a slow network holds them: from the
    // first, with all five waiting when the page goes; from the third, with
    // two stored; and the counter alone (`bumpUsage`), which the deck used
    // to move after storing the swipe. Each run follows the Matches link
    // and loads the deck again. The page left for must store every like the
    // deck announced, and the deck loaded again must have counted them all,
    // 25 of 25, and deal none of the five again. In a session of its own,
    // since the runs spend fifteen likes, and with nobody's like waiting on
    // the account, so that no like makes a match whose overlay takes the
    // keyboard.
    const leaving = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = leaving.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () {
        const uid = window.ZC.auth.current.uid;
        const key = window.ZC.store.KEYS.swipes;
        const swipes = JSON.parse(localStorage.getItem(key) || '{}');
        Object.keys(swipes).forEach(function (id) {
          if (swipes[id] && swipes[id].to === uid) delete swipes[id];
        });
        localStorage.setItem(key, JSON.stringify(swipes));
        return uid;
      });
      // The likes among `uids` stored for this account, and its count, read
      // straight out of storage: the deck's own reads are not what is asked.
      const storedOf = function (uids) {
        return p.evaluate(function (args) {
          const store = window.ZC.store;
          const swipes = JSON.parse(localStorage.getItem(store.KEYS.swipes) || '{}');
          const users = JSON.parse(localStorage.getItem(store.KEYS.users) || '{}');
          return {
            liked: args.uids.filter(function (uid) {
              return !!swipes[args.me + '_' + uid] && swipes[args.me + '_' + uid].action === 'like';
            }).length,
            counted: ((users[args.me] || {}).usage || {}).likes
          };
        }, { me: mine, uids: uids });
      };
      const RUNS = [
        { name: 'with all five waiting behind the first', heldFrom: 1, countHeld: false, before: 0 },
        { name: 'with two stored and the third held', heldFrom: 3, countHeld: false, before: 2 },
        { name: 'with the counter held on its own, as the deck used to count after the swipe', heldFrom: 0, countHeld: true, before: 1 }
      ];
      for (const run of RUNS) {
        const logged = leaving.errors.length;
        await p.evaluate(function (uid) {
          return window.ZC.store.updateUser(uid, {
            usage: { date: window.ZC.util.todayKey(), likes: 20, superLikes: 0, rewinds: 0 }
          });
        }, mine);
        await p.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card');
        const fiveLeft = await becomes(p, function () {
          return /^5 of 25 likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
        });
        await p.evaluate(function (args) {
          const store = window.ZC.store;
          const real = store.recordSwipe;
          let calls = 0;
          store.recordSwipe = function () {
            calls += 1;
            if (args.heldFrom && calls >= args.heldFrom) return new Promise(function () {});
            return real.apply(store, arguments);
          };
          if (args.countHeld) store.bumpUsage = function () { return new Promise(function () {}); };
        }, run);
        const liked = [];
        const said = [];
        for (let i = 0; i < 5; i += 1) {
          const before = await topCard(p);
          await p.keyboard.press('ArrowRight');
          if (!before.uid || !(await movedOff(p, before.uid))) break;
          liked.push(before.uid);
          said.push(((await p.textContent('#deck-status')) || '').split('.')[0]);
        }
        // The page goes once the writes the run lets through have landed.
        await becomes(p, function (args) {
          const swipes = JSON.parse(localStorage.getItem(window.ZC.store.KEYS.swipes) || '{}');
          return args.uids.filter(function (uid) { return !!swipes[args.me + '_' + uid]; }).length >= args.before;
        }, { me: mine, uids: liked, before: run.before });
        const leftWith = await storedOf(liked);
        await p.evaluate(function () {
          Array.prototype.filter.call(document.querySelectorAll('a[href$="matches.html"]'), function (link) {
            return link.offsetParent !== null;
          })[0].click();
        });
        await p.waitForURL(h.pageUrl('matches'));
        const storedThere = await becomes(p, function (args) {
          const swipes = JSON.parse(localStorage.getItem(window.ZC.store.KEYS.swipes) || '{}');
          return args.uids.every(function (uid) { return !!swipes[args.me + '_' + uid]; });
        }, { me: mine, uids: liked });
        // Not waited on for a card: the last run likes the last of the fifteen
        // this account is dealt, and the deck comes back empty.
        await p.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        await becomes(p, function () {
          return / likes left today/.test(document.getElementById('usage-hint').textContent || '');
        });
        const back = await storedOf(liked);
        const dealt = await p.evaluate(function (uids) {
          return {
            hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0],
            again: Array.prototype.map.call(document.querySelectorAll('#deck-stack .swipe-card'), function (card) {
              return card.dataset.uid;
            }).filter(function (uid) { return uids.indexOf(uid) !== -1; }).length
          };
        }, liked);
        const errors = leaving.errors.slice(logged);
        t.check('leaving the deck ' + run.name + ' stores and counts every like it said it made, and deals none of them again',
          fiveLeft && liked.length === 5 && said.every(function (line) { return /^Liked /.test(line); }) &&
            storedThere && back.liked === 5 && back.counted === 25 && /^0 of 25 likes left today/.test(dealt.hint) &&
            dealt.again === 0 && errors.length === 0,
          (fiveLeft ? '' : 'the deck never showed 5 of 25 left; ') + 'said ' + JSON.stringify(said) +
            '; as it left, ' + leftWith.liked + ' of ' + liked.length + ' stored and the count at ' + leftWith.counted +
            '; ' + (storedThere ? 'all stored' : 'not all stored') + ' on the page left for; back on the deck, ' +
            back.liked + ' stored, counted ' + back.counted + ', "' + dealt.hint + '", ' + dealt.again + ' of them dealt again' +
            (errors.length ? '; logged ' + errors.slice(0, 2).join(' | ') : ''));
      }
    } finally {
      await leaving.context.close();
    }

    /* ---- a tab opened while the deck still has likes waiting ---- */

    // A page of the same browser stores what a deck noted and has not stored
    // yet, as the page after a deck that went does, and it may do so while the
    // deck is still open: a conversation opened in a new tab while the deck's
    // likes wait their turn. The deck's own write then finds each like on
    // record, and the store says it is the deck's own (`replayed`), so the
    // deck says nothing of a decision made before, and teaches the like as
    // its own. Round 31's review measured it with that word kept from the
    // deck: ten likes from 15 of 25, each of the deck's writes 400 ms late,
    // and matches.html open in a second tab for 2.5 s. Every like was stored
    // and counted once, and the deck said "You had already liked <name> —
    // that decision stands, and this one was not counted." of nine of the
    // ten. Here the deck's writes are held until the second tab has stored all
    // five likes and closed, and then let through. In a session of its own,
    // since it spends five likes, and with nobody's like waiting on the
    // account, as above.
    const tabbed = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = tabbed.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () {
        const uid = window.ZC.auth.current.uid;
        const key = window.ZC.store.KEYS.swipes;
        const swipes = JSON.parse(localStorage.getItem(key) || '{}');
        Object.keys(swipes).forEach(function (id) {
          if (swipes[id] && swipes[id].to === uid) delete swipes[id];
        });
        localStorage.setItem(key, JSON.stringify(swipes));
        return window.ZC.store.updateUser(uid, {
          usage: { date: window.ZC.util.todayKey(), likes: 20, superLikes: 0, rewinds: 0 }
        }).then(function () { return uid; });
      });
      // The likes among `uids` stored for this account, its count, and the
      // likes its learning map has been taught, read straight out of storage.
      const storedOf = function (tab, uids) {
        return tab.evaluate(function (args) {
          const store = window.ZC.store;
          const swipes = JSON.parse(localStorage.getItem(store.KEYS.swipes) || '{}');
          const account = JSON.parse(localStorage.getItem(store.KEYS.users) || '{}')[args.me] || {};
          return {
            liked: args.uids.filter(function (uid) {
              return !!swipes[args.me + '_' + uid] && swipes[args.me + '_' + uid].action === 'like';
            }).length,
            counted: (account.usage || {}).likes,
            taught: (account.learning || {}).likeCount || 0
          };
        }, { me: mine, uids: uids });
      };
      await p.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#deck-stack .swipe-card');
      const fiveLeft = await becomes(p, function () {
        return /^5 of 25 likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
      });
      // The deck's writes wait for the gate, and its toasts are recorded as
      // they are raised, since a toast removes itself after a few seconds.
      await p.evaluate(function () {
        const store = window.ZC.store;
        const real = store.recordSwipe;
        const gate = new Promise(function (resolve) { window.__zcLetThrough = resolve; });
        window.__zcAnswered = 0;
        store.recordSwipe = function () {
          const args = arguments;
          return gate.then(function () { return real.apply(store, args); }).then(function (answer) {
            window.__zcAnswered += 1;
            return answer;
          }, function (err) {
            window.__zcAnswered += 1;
            throw err;
          });
        };
        window.__zcToasts = [];
        new window.MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              if (node.classList && node.classList.contains('toast')) window.__zcToasts.push((node.textContent || '').trim());
            });
          });
        }).observe(document.body, { childList: true, subtree: true });
      });
      const before = await storedOf(p, []);
      const liked = [];
      const said = [];
      for (let i = 0; i < 5; i += 1) {
        const top = await topCard(p);
        await p.keyboard.press('ArrowRight');
        if (!top.uid || !(await movedOff(p, top.uid))) break;
        liked.push(top.uid);
        said.push(((await p.textContent('#deck-status')) || '').split('.')[0]);
      }
      // The conversations, in a second tab, while the deck holds every like
      // it announced.
      const tab = tabbed.watch(await tabbed.context.newPage());
      await tab.goto(ctx.base + '/matches.html');
      const storedThere = await becomes(tab, function (args) {
        const store = window.ZC && window.ZC.store;
        const swipes = store ? JSON.parse(localStorage.getItem(store.KEYS.swipes) || '{}') : {};
        return args.uids.every(function (uid) { return !!swipes[args.me + '_' + uid]; });
      }, { me: mine, uids: liked });
      const there = await storedOf(tab, liked);
      await tab.close();
      await p.bringToFront();
      await p.evaluate(function () { window.__zcLetThrough(); });
      // Done once the deck has had each write answered and taught each like.
      const finished = await becomes(p, function (args) {
        const account = JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users) || '{}')[args.me] || {};
        return window.__zcAnswered === args.answered && ((account.learning || {}).likeCount || 0) >= args.taught;
      }, { me: mine, answered: liked.length, taught: before.taught + liked.length });
      const after = await storedOf(p, liked);
      const deck = await p.evaluate(function () {
        return {
          answered: window.__zcAnswered,
          toasts: window.__zcToasts.slice(),
          hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0]
        };
      });
      t.check('a tab opened while the deck holds five likes stores and counts them, and the deck, told each is its own, says nothing of an earlier decision, counts none again and teaches each once',
        fiveLeft && liked.length === 5 && said.every(function (line) { return /^Liked /.test(line); }) &&
          storedThere && there.liked === 5 && there.counted === 25 && finished && deck.toasts.length === 0 &&
          after.liked === 5 && after.counted === 25 && after.taught === before.taught + 5 &&
          /^0 of 25 likes left today/.test(deck.hint) && tabbed.errors.length === 0,
        (fiveLeft ? '' : 'the deck never showed 5 of 25 left; ') + 'said ' + JSON.stringify(said) +
          '; the second tab stored ' + there.liked + ' of ' + liked.length + ', counted ' + there.counted +
          ', taught ' + (there.taught - before.taught) + '; the deck had ' + deck.answered + ' writes answered and toasted ' +
          JSON.stringify(deck.toasts) + '; then ' + after.liked + ' stored, counted ' + after.counted + ', taught ' +
          (after.taught - before.taught) + ', "' + deck.hint + '"' +
          (tabbed.errors.length ? '; logged ' + tabbed.errors.slice(0, 2).join(' | ') : ''));
    } finally {
      await tabbed.context.close();
    }

    /* ---- the second-to-last like ---- */

    // A like is reserved the moment it is pressed, and the reservation has to
    // go in the same step as the first read of the counter that includes the
    // like, or for that moment the like is counted twice. It used to be given
    // back only after that read had been painted. With two likes left the
    // paint in between said none were, and disabled the Like button under the
    // keyboard that had just pressed it: the button was enabled again in the
    // same task, but by then the deck had paid the focus back onto the card,
    // where the next Enter opened the explanation instead of liking. Every
    // change to the button and to the hint is recorded as it is made, because
    // that state was put right before anything could have been read off the
    // screen.
    //
    // And a like pressed while the one before it had been counted but not yet
    // re-read was measured against a counter that already held the first like
    // AND the first like's reservation: with two left it was refused as over
    // the limit. Holding the re-read open (the budgets' read a swipe makes
    // after its count) holds the deck in that window for as long as it takes.
    //
    // In a session of its own, because each check spends the last of a day's
    // likes and a few cards, and by this point this page's deck has too few
    // cards left.
    const spare = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = spare.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const stackOf = function () {
        return p.evaluate(function () {
          return Array.prototype.map.call(
            document.querySelectorAll('#deck-stack .swipe-card:not([data-exiting])'),
            function (node) { return node.dataset.uid || ''; });
        });
      };
      // Two likes left, two cards in the stack, and on top somebody who has
      // not liked us, so no match overlay goes up and takes the keyboard.
      const twoLikesLeft = async function () {
        const limit = await p.evaluate(function (uid) {
          const store = window.ZC.store;
          return Promise.all([store.canSpend(uid, 'likes'), store.getUsage(uid)]).then(function (got) {
            const usage = got[1];
            return store.updateUser(uid, {
              usage: { date: usage.date, likes: got[0].limit - 2, superLikes: usage.superLikes, rewinds: usage.rewinds }
            }).then(function () { return got[0].limit; });
          });
        }, mine);
        await p.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card');
        const shown = await becomes(p, function (all) {
          return (document.getElementById('usage-hint').textContent || '').indexOf('2 of ' + all + ' likes left') === 0;
        }, limit);
        if (!shown) return false;
        const likers = await p.evaluate(function (uid) {
          return window.ZC.store.getLikesReceived(uid).then(function (list) {
            return list.map(function (doc) { return doc.uid; });
          });
        }, mine);
        for (let i = 0; i < 25; i += 1) {
          const stack = await stackOf();
          if (stack.length < 2) return false;
          if (likers.indexOf(stack[0]) === -1) return true;
          await p.keyboard.press('ArrowLeft');
          if (!(await movedOff(p, stack[0]))) return false;
        }
        return false;
      };
      // The day's likes as stored, looked at until they are all spent or five
      // seconds have passed. Polled in the page, for the reason `storedAction`
      // gives.
      const allLikesSpent = function () {
        return p.evaluate(function (uid) {
          const store = window.ZC.store;
          const deadline = Date.now() + 5000;
          function poll() {
            return Promise.all([store.getUsage(uid), store.canSpend(uid, 'likes')]).then(function (got) {
              if (got[0].likes === got[1].limit || Date.now() > deadline) return { likes: got[0].likes, limit: got[1].limit };
              return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
            });
          }
          return poll();
        }, mine);
      };
      const said = function () {
        return p.evaluate(function () { return (document.getElementById('deck-status').textContent || '').trim(); });
      };

      const fromButton = await twoLikesLeft();
      const onButton = await stackOf();
      // The deck re-reads its budgets once a like has been counted, and that
      // read coming back is the last thing the like does. It is counted here,
      // so the check waits for it rather than for a length of time.
      await p.evaluate(function () {
        const store = window.ZC.store;
        const like = document.getElementById('btn-like');
        const hint = document.getElementById('usage-hint');
        const seen = { reads: 0, disabled: 0, hints: [], canSpendAll: store.canSpendAll };
        window.__zcSeen = seen;
        seen.watch = new window.MutationObserver(function (records) {
          records.forEach(function (record) {
            // No old value: the attribute was not there, so this is the
            // button becoming disabled.
            if (record.target === like) {
              if (record.oldValue === null) seen.disabled += 1;
              return;
            }
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              seen.hints.push((node.textContent || '').split(' · ')[0]);
            });
          });
        });
        seen.watch.observe(like, { attributes: true, attributeFilter: ['disabled'], attributeOldValue: true });
        seen.watch.observe(hint, { childList: true });
        store.canSpendAll = function () {
          return seen.canSpendAll.apply(store, arguments).then(function (answer) {
            seen.reads += 1;
            return answer;
          });
        };
      });
      await p.focus('#btn-like');
      await p.keyboard.press('Enter');
      const reread = fromButton && await becomes(p, function () { return window.__zcSeen.reads > 0; });
      const pressed = await p.evaluate(function () {
        const seen = window.__zcSeen;
        const active = document.activeElement;
        window.ZC.store.canSpendAll = seen.canSpendAll;
        seen.watch.disconnect();
        delete window.__zcSeen;
        return {
          disabled: seen.disabled,
          hints: seen.hints,
          focus: !active || active === document.body ? 'body' : (active.id || active.className),
          likeDisabled: document.getElementById('btn-like').disabled
        };
      });
      const likedFromButton = reread ? await storedAction(p, mine, onButton[0]) : null;
      // What the person does next: Enter again, for the last like.
      await p.keyboard.press('Enter');
      const lastLike = reread ? await storedAction(p, mine, onButton[1]) : null;
      const afterLast = await said();
      // Counted before the page is reloaded under it, so the count cannot land
      // on top of the two likes the next check starts from.
      if (lastLike === 'like') await allLikesSpent();
      t.check('with two likes left, Enter on the Like button likes and leaves the focus on the button, which stays enabled, so the next Enter likes too',
        reread && likedFromButton === 'like' && pressed.focus === 'btn-like' && !pressed.likeDisabled &&
          pressed.disabled === 0 && pressed.hints.length > 0 &&
          pressed.hints.every(function (text) { return text.indexOf('1 of ') === 0; }) && lastLike === 'like',
        (fromButton ? '' : 'the deck never showed two likes left with somebody who has not liked us on top; ') +
        (reread ? '' : 'the like never re-read its budget; ') +
        'stored ' + (likedFromButton || 'nothing') + ', focus then on ' + pressed.focus +
        ', the button disabled ' + pressed.disabled + ' time(s) and ' + (pressed.likeDisabled ? 'still is' : 'enabled after') +
        ', hints ' + JSON.stringify(pressed.hints) + '; the next Enter: ' + (lastLike || 'no like') +
        ', said ' + JSON.stringify(afterLast));
      await h.closeBurst(p);

      const inWindow = await twoLikesLeft();
      const pair = await stackOf();
      await p.evaluate(function () {
        const store = window.ZC.store;
        const held = { canSpendAll: store.canSpendAll, release: null };
        window.__zcHeld = held;
        // Only the first like's re-read is held. The second like's bookkeeping
        // runs after the first one's, so it reaches its own once this is let go.
        store.canSpendAll = function () {
          const args = arguments;
          store.canSpendAll = held.canSpendAll;
          return new Promise(function (resolve) { held.release = resolve; })
            .then(function () { return held.canSpendAll.apply(store, args); });
        };
      });
      await p.keyboard.press('ArrowRight');
      // `persistSwipe` re-reads the budgets after the count has landed, so a
      // held re-read means the first like is counted and not yet re-read.
      const between = inWindow && await movedOff(p, pair[0]) &&
        await becomes(p, function () { return !!window.__zcHeld.release; });
      if (between) await p.keyboard.press('ArrowRight');
      const tookSecond = between && await movedOff(p, pair[1]);
      const refused = await said();
      await p.evaluate(function () {
        const held = window.__zcHeld;
        window.ZC.store.canSpendAll = held.canSpendAll;
        delete window.__zcHeld;
        if (held.release) held.release();
      });
      const spentBoth = await allLikesSpent();
      const secondStored = tookSecond ? await storedAction(p, mine, pair[1]) : null;
      t.check('and a like pressed while the one before it is between its count and the re-read is measured against that like once, not twice',
        tookSecond && secondStored === 'like' && spentBoth.likes === spentBoth.limit,
        (inWindow ? '' : 'the deck never showed two likes left with somebody who has not liked us on top; ') +
        (between ? '' : 'the first like never reached its re-read; ') +
        'the second like ' + (tookSecond ? 'was taken and stored as ' + (secondStored || 'nothing') : 'left its card on top') +
        ', said ' + JSON.stringify(refused) + '; likes ' + spentBoth.likes + ' of ' + spentBoth.limit + ' spent');
      await h.closeBurst(p);
    } finally {
      await spare.context.close();
    }
    t.check('and that session logged no console errors, page errors or unhandled rejections',
      spare.errors.length === 0, spare.errors.slice(0, 3).join(' | '));

    /* ---- a like checked against a count that holds the like before it ---- */

    // A like is counted in the write that stores it, and answered only once
    // the store has looked for a match after it. A like pressed in between was
    // checked against a counter that already held the first like, the first
    // like's hold still held, and the deck counted that like twice. Round 31
    // measured it against the emulators, where the store takes a round trip
    // to look (10-firebase has it with the real SDK): the deck said none were
    // left with one left, raised the limit banner and disabled Like, and a
    // like pressed then was refused, as if the day's likes were used up. Here
    // the first like's answer is held once the store has stored and counted
    // it, which holds the deck in that window for as long as it takes. In a
    // session of its own, because each run spends the last of a day's likes
    // and a few cards, and the session above has too few cards left.
    const inFlight = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = inFlight.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      // Three likes left: the second must leave the deck saying one is left,
      // and the third must be taken.
      const threeLeft = await run.likesLeft(3, 3);
      const three = await run.stackOf();
      await run.holdNextAnswer();
      const firstOfThree = threeLeft ? await run.likeOn(three[0]) : 'not pressed';
      // Stored and counted, with its answer held.
      const counted = firstOfThree === 'taken' && await run.answerHeld();
      const secondOfThree = counted ? await run.likeOn(three[1]) : 'not pressed';
      const afterSecond = await run.deckShows();
      const thirdOfThree = secondOfThree === 'taken' ? await run.likeOn(three[2]) : 'not pressed';
      const atThird = await run.deckShows();
      await run.letGo();
      const spentThree = await run.allLikesSpent();
      const storedThree = [];
      for (const uid of three.slice(0, 3)) storedThree.push(thirdOfThree === 'taken' ? await storedAction(p, mine, uid) : null);
      t.check('a like pressed while the one before it is stored and counted, and not yet answered, is measured against that like once: with three likes left, the deck then says one is left, with no limit banner and Like enabled',
        counted && secondOfThree === 'taken' && afterSecond.hint.indexOf('1 of ') === 0 && !afterSecond.banner &&
          !afterSecond.likeDisabled,
        (threeLeft ? '' : 'the deck never showed three likes left with somebody who has not liked us on top; ') +
        (counted ? '' : 'the first like came to ' + firstOfThree + ', its answer ' + (firstOfThree === 'taken' ? 'never held' : 'not asked for') + '; ') +
        'the second like came to ' + secondOfThree + ', and the deck then said "' + afterSecond.hint + '", the banner ' +
        (afterSecond.banner ? 'up' : 'down') + ', Like ' + (afterSecond.likeDisabled ? 'disabled' : 'enabled'));
      t.check('and the last like, pressed in that same window, is taken, stored and counted, and nothing says the day\'s likes are used up before it',
        thirdOfThree === 'taken' && storedThree.length === 3 &&
          storedThree.every(function (action) { return action === 'like'; }) &&
          spentThree.likes === spentThree.limit && !run.usedUp(afterSecond) && !run.usedUp(atThird),
        'the third like came to ' + thirdOfThree + ', said ' + JSON.stringify(atThird.said) + ', toasts ' +
        JSON.stringify(atThird.toasts) + '; stored ' + JSON.stringify(storedThree) + ', likes ' + spentThree.likes +
        ' of ' + spentThree.limit + ' spent');
      await h.closeBurst(p);

      // And a like whose check was asked for before the like before it was
      // answered, and came back after: that like was counted by then, and its
      // hold given back only by a read asked for after it was answered, so
      // with two likes left the last one was refused. The round 31 hunt
      // measured that order, when the count was a write of its own after the
      // swipe's. Here the check is held until the first like has been answered
      // and its own re-read asked for, and that re-read until the check is
      // back, so the check is the first read applied that counts the first
      // like.
      const twoLeft = await run.likesLeft(2, 2);
      const two = await run.stackOf();
      await run.holdNextAnswer();
      const firstOfTwo = twoLeft ? await run.likeOn(two[0]) : 'not pressed';
      const countedFirst = firstOfTwo === 'taken' && await run.answerHeld();
      if (countedFirst) {
        await p.evaluate(function () {
          const store = window.ZC.store;
          const held = { canSpend: store.canSpend, canSpendAll: store.canSpendAll, asked: false, reread: false, read: null, release: null };
          window.__zcReads = held;
          // The second like's check, and nothing after it.
          store.canSpend = function () {
            const args = arguments;
            store.canSpend = held.canSpend;
            held.asked = true;
            return new Promise(function (resolve) { held.read = resolve; })
              .then(function () { return held.canSpend.apply(store, args); });
          };
          // The first like's re-read, asked for once it is answered.
          store.canSpendAll = function () {
            const args = arguments;
            store.canSpendAll = held.canSpendAll;
            held.reread = true;
            return new Promise(function (resolve) { held.release = resolve; })
              .then(function () { return held.canSpendAll.apply(store, args); });
          };
        });
        await p.keyboard.press('ArrowRight');
      }
      const asked = countedFirst && await becomes(p, function () { return window.__zcReads.asked; });
      if (asked) await run.letGo();
      const answered = asked && await becomes(p, function () { return window.__zcReads.reread; });
      if (answered) await p.evaluate(function () { window.__zcReads.read(); });
      const lastOfTwo = answered ? await run.cameTo(two[1]) : 'not checked';
      const atLast = await run.deckShows();
      await p.evaluate(function () {
        const held = window.__zcReads;
        if (!held) return;
        window.ZC.store.canSpend = held.canSpend;
        window.ZC.store.canSpendAll = held.canSpendAll;
        delete window.__zcReads;
        if (held.read) held.read();
        if (held.release) held.release();
      });
      await run.letGo();
      const spentTwo = await run.allLikesSpent();
      const lastStored = lastOfTwo === 'taken' ? await storedAction(p, mine, two[1]) : null;
      t.check('and so is a like whose check was asked for before the like before it was answered, and came back after: with two likes left, the last one is taken and stored, not refused, and the session logs nothing',
        lastOfTwo === 'taken' && lastStored === 'like' && spentTwo.likes === spentTwo.limit && !run.usedUp(atLast) &&
          inFlight.errors.length === 0,
        (twoLeft ? '' : 'the deck never showed two likes left with somebody who has not liked us on top; ') +
        (countedFirst ? '' : 'the first like came to ' + firstOfTwo + ', its answer never held; ') +
        (asked ? '' : 'the second like never asked for its check; ') +
        (answered ? '' : 'the first like never asked for its re-read once let go; ') +
        'the last like came to ' + lastOfTwo + ' and was stored as ' + (lastStored || 'nothing') + ', said ' +
        JSON.stringify(atLast.said) + '; likes ' + spentTwo.likes + ' of ' + spentTwo.limit + ' spent' +
        (inFlight.errors.length ? '; logged ' + inFlight.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await inFlight.context.close();
    }

    // The count cannot say whose like moved it: one spent on another device
    // of the account moves it the same way. Only a like the deck has sent to
    // the store is taken to be in its count, so only that like's hold can go
    // with it; one still waiting its turn behind the first like's answer
    // cannot.
    // With four likes left and that answer held, the second like is taken, a
    // like is then spent elsewhere (the store's own count moved, as another
    // device's like moves it), and the third like is taken: the deck must say
    // none are left, refuse a fourth, and end the day at 25 of 25. Measured
    // with `sent` left out of dashboard.js giveBackIncluded: the second like's
    // hold went with the count moved elsewhere, the deck said one was left
    // after the third, and took the fourth, 26 of 25. In a session of its
    // own, for the cards.
    const spentAway = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = spentAway.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);
      const fourLeft = await run.likesLeft(4, 3);
      const four = await run.stackOf();
      await run.holdNextAnswer();
      const first = fourLeft ? await run.likeOn(four[0]) : 'not pressed';
      const counted = first === 'taken' && await run.answerHeld();
      const second = counted ? await run.likeOn(four[1]) : 'not pressed';
      const spentElsewhere = second === 'taken' && await p.evaluate(function (uid) {
        return window.ZC.store.bumpUsage(uid, 'likes', 1).then(function (usage) { return usage.likes; });
      }, mine);
      const third = spentElsewhere ? await run.likeOn(four[2]) : 'not pressed';
      const afterThird = await run.deckShows();
      const fourthOn = (await run.stackOf())[0] || '';
      const fourth = third === 'taken' && fourthOn ? await run.likeOn(fourthOn) : 'not pressed';
      await run.letGo();
      const spent = await run.allLikesSpent();
      // Read once every like the deck took is stored, a fourth among them if
      // it was taken, so the count has moved as far as it will.
      const took = four.slice(0, 3).concat(fourth === 'taken' ? [fourthOn] : []);
      for (const uid of took) await storedAction(p, mine, uid);
      const ended = await p.evaluate(function (uid) {
        return window.ZC.store.getUsage(uid).then(function (usage) { return usage.likes; });
      }, mine);
      t.check('and a like spent on another device while the deck\'s likes wait their turn is not taken for one of them while they wait: with four left, after the third like the deck says none are left, a fourth is refused, and the day ends at 25 of 25',
        third === 'taken' && afterThird.hint.indexOf('0 of ') === 0 && afterThird.banner && fourth === 'refused' &&
          ended === spent.limit && spentAway.errors.length === 0,
        (fourLeft ? '' : 'the deck never showed four likes left with somebody who has not liked us on top; ') +
        'the first like came to ' + first + (counted ? ', its answer held' : '') + ', the second to ' + second +
        ', the count spent elsewhere at ' + spentElsewhere + ', the third to ' + third + ', and the deck then said "' +
        afterThird.hint + '", the banner ' + (afterThird.banner ? 'up' : 'down') + '; the fourth came to ' + fourth +
        '; the day ended at ' + ended + ' of ' + spent.limit +
        (spentAway.errors.length ? '; logged ' + spentAway.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await spentAway.context.close();
    }

    /* ---- a like held behind one that writes no count ---- */

    // Each hold waits for the count its like makes, the likes held before it
    // taken to be counted first. One may never be: its write fails, or finds
    // on record a decision made in another tab, and writes no count. The count
    // then never reached what the next like's hold waited for, and a like
    // checked once that next like was counted, before it was answered,
    // counted it twice all the same. Round 31's review measured it with two
    // likes left, the first like's write held before the store and the
    // second's answer held once it was stored and counted: after the first
    // write failed, or found a pass made in another tab, the last like was
    // refused at 24 of 25, the deck saying the day's likes were used up and to
    // go Premium, and the day ended at 24. Here every write is held before the
    // store and let through, or failed, in turn. In a session of its own, for
    // the cards.
    const uncounted = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = uncounted.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      // A pass made in another tab on the card on top, and two likes left.
      const passLeft = await run.likesLeft(2, 3);
      const passRun = await run.stackOf();
      const passedAt = passLeft ? await run.swipedElsewhere(passRun[0], 'pass') : null;
      await run.holdWrites();
      const onPass = typeof passedAt === 'number' ? await run.likeAfresh(passRun[0]) : 'not pressed';
      const onPassOut = onPass === 'taken' && await run.writesAsked(1);
      const afterPass = onPassOut ? await run.likeAfresh(passRun[1]) : 'not pressed';
      // The first write finds the pass on record and writes no count, and the
      // second goes out after it, its answer held once it is stored and
      // counted.
      const passFound = afterPass === 'taken' && await run.writeGoes(false);
      const afterPassCounted = passFound && await run.writesAsked(2) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const passCount = afterPassCounted ? await run.likesStored() : null;
      const lastAfterPass = afterPassCounted ? await run.likeAfresh(passRun[2]) : 'not pressed';
      const atLastAfterPass = await run.deckShows();
      await run.writesFree();
      const passSpent = await run.allLikesSpent();
      const lastAfterPassStored = lastAfterPass === 'taken' ? await storedAction(p, mine, passRun[2]) : null;
      t.check('a like whose write finds on record a pass made in another tab, and writes no count, leaves no place for the like after it to wait for: with two likes left, the last like, pressed once that like is stored and counted and before it is answered, is taken and stored, and the day ends at 25 of 25',
        lastAfterPass === 'taken' && lastAfterPassStored === 'like' && passSpent.likes === passSpent.limit &&
          !run.usedUp(atLastAfterPass),
        (passLeft ? '' : 'the deck never showed two likes left, three cards, and somebody who has not liked us on top; ') +
        'the pass in another tab left ' + passedAt + ' stored, the like on its card came to ' + onPass +
        (onPassOut ? ', its write held' : '') + ', the next like to ' + afterPass +
        (afterPassCounted ? ', stored and counted at ' + passCount + ' with its answer held' : ', never stored with its answer held') +
        '; the last like came to ' + lastAfterPass + ', said ' + JSON.stringify(atLastAfterPass.said) + ', toasts ' +
        JSON.stringify(atLastAfterPass.toasts) + ', and was stored as ' + (lastAfterPassStored || 'nothing') + '; likes ' +
        passSpent.likes + ' of ' + passSpent.limit + ' spent');
      await h.closeBurst(p);

      // A like whose write fails, its card put back on top, and two likes
      // left.
      const failLeft = await run.likesLeft(2, 2);
      const failRun = await run.stackOf();
      await run.holdWrites();
      const lost = failLeft ? await run.likeAfresh(failRun[0]) : 'not pressed';
      const lostOut = lost === 'taken' && await run.writesAsked(1);
      const afterLost = lostOut ? await run.likeAfresh(failRun[1]) : 'not pressed';
      // The first write fails, and the deck puts its card back; the second
      // goes out after it, its answer held once it is stored and counted.
      const putBack = afterLost === 'taken' && await run.writeFails() && await becomes(p, function (uid) {
        const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
        return !!card && card.dataset.uid === uid;
      }, failRun[0]);
      const afterLostCounted = putBack && await run.writesAsked(2) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const lostCount = afterLostCounted ? await run.likesStored() : null;
      const again = afterLostCounted ? await run.likeAfresh(failRun[0]) : 'not pressed';
      const atAgain = await run.deckShows();
      await run.writesFree();
      const failSpent = await run.allLikesSpent();
      const againStored = again === 'taken' ? await storedAction(p, mine, failRun[0]) : null;
      t.check('and so does a like whose write failed: with two likes left, that like pressed again once the like after it is stored and counted, and before it is answered, is taken and stored, and the day ends at 25 of 25',
        again === 'taken' && againStored === 'like' && failSpent.likes === failSpent.limit && !run.usedUp(atAgain),
        (failLeft ? '' : 'the deck never showed two likes left, two cards, and somebody who has not liked us on top; ') +
        'the first like came to ' + lost + (lostOut ? ', its write held' : '') + ', the next like to ' + afterLost +
        (putBack ? ', the first write failed with its card put back' : ', the first card never put back') +
        (afterLostCounted ? ', the next like stored and counted at ' + lostCount + ' with its answer held' : '') +
        '; pressed again, the first like came to ' + again + ', said ' + JSON.stringify(atAgain.said) + ', toasts ' +
        JSON.stringify(atAgain.toasts) + ', and was stored as ' + (againStored || 'nothing') + '; likes ' +
        failSpent.likes + ' of ' + failSpent.limit + ' spent');
      await h.closeBurst(p);

      // But a like on record may have been counted after the deck's like was
      // checked, and then it stands in that like's place: a like made on the
      // same person on another device in that same moment, or the deck's own
      // write run again by the SDK after the answer to one that committed was
      // lost. Two likes left, a like made on another device on the card on top
      // once the deck's like on it is out, and the deck's next like out after
      // it, not yet counted: a like pressed then must be refused, and the day
      // must end at 25 of 25.
      const likeLeft = await run.likesLeft(2, 3);
      const likeRun = await run.stackOf();
      await run.holdWrites();
      const onLike = likeLeft ? await run.likeAfresh(likeRun[0]) : 'not pressed';
      const onLikeOut = onLike === 'taken' && await run.writesAsked(1);
      const afterLike = onLikeOut ? await run.likeAfresh(likeRun[1]) : 'not pressed';
      const likedAt = afterLike === 'taken' ? await run.swipedElsewhere(likeRun[0], 'like') : null;
      // The first write finds that like on record and writes no count, and the
      // second goes out after it and is held before the store.
      const likeFound = typeof likedAt === 'number' && await run.writeGoes(false);
      const afterLikeOut = likeFound && await run.writesAsked(2);
      const overLike = afterLikeOut ? await run.likeAfresh(likeRun[2]) : 'not pressed';
      const atOverLike = await run.deckShows();
      await run.writesFree();
      const likeSpent = await run.allLikesSpent();
      const likeEnded = await run.endedAt([likeRun[1]].concat(overLike === 'taken' ? [likeRun[2]] : []));
      t.check('but a like it finds on record, made on another device after its own like was checked, is taken to stand in that like\'s place: with two likes left, a like pressed while the like after it is out and not yet counted is refused, the day ends at 25 of 25, and the session logs nothing',
        overLike === 'refused' && likeEnded === likeSpent.limit && uncounted.errors.length === 0,
        (likeLeft ? '' : 'the deck never showed two likes left, three cards, and somebody who has not liked us on top; ') +
        'the like on the card on top came to ' + onLike + (onLikeOut ? ', its write held' : '') + ', the next like to ' +
        afterLike + ', the like on another device left ' + likedAt + ' stored, the first write ' +
        (likeFound ? 'let through' : 'never let through') + ', the next ' + (afterLikeOut ? 'out and held' : 'never out') +
        '; the like pressed then came to ' + overLike + ', and the deck said "' + atOverLike.hint + '", the banner ' +
        (atOverLike.banner ? 'up' : 'down') + '; the day ended at ' + likeEnded + ' of ' + likeSpent.limit +
        (uncounted.errors.length ? '; logged ' + uncounted.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await uncounted.context.close();
    }

    // A hold goes with a count only once its like can be in it: one more than
    // the count its own check found, with the likes held before it on top.
    // Round 31's review measured that count left one short of that: with
    // three likes left and every write held before the store, the third
    // like's check found the first like counted and the second out, not yet
    // counted, and took the count for the second's, and the fourth like was
    // taken, 26 of 25. And a like found on record as a pass lowers that count
    // for the likes after it only while its own hold is held: once a like
    // spent on another device has been taken for it, that like stands in its
    // place. Its own hold goes as that answer comes. Kept until the read the
    // answer asks for came back, it was counted by a check asked before the
    // answer and answered after it: with two likes left, the deck said none
    // were left as it said that like was not counted, and refused the last
    // like, the day ending at 24. Here every write is held before the store
    // and let through in turn, and in the last run the last like's check and
    // that read too. In a session of its own, for the cards.
    const standIn = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = standIn.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      const threeLeft = await run.likesLeft(3, 3);
      const trio = await run.stackOf();
      await run.holdWrites();
      const first = threeLeft ? await run.likeAfresh(trio[0]) : 'not pressed';
      const firstOut = first === 'taken' && await run.writesAsked(1);
      const second = firstOut ? await run.likeAfresh(trio[1]) : 'not pressed';
      // The first write goes through, stored and counted, and the second goes
      // out after it and is held before the store.
      const secondOut = second === 'taken' && await run.writeGoes(false) && await run.writesAsked(2);
      const firstCount = secondOut ? await run.likesStored() : null;
      const third = secondOut ? await run.likeAfresh(trio[2]) : 'not pressed';
      const afterThird = await run.deckShows();
      const fourthOn = (await run.stackOf())[0] || '';
      const fourth = third === 'taken' && fourthOn ? await run.likeAfresh(fourthOn) : 'not pressed';
      await run.writesFree();
      const trioSpent = await run.allLikesSpent();
      const trioEnded = await run.endedAt(trio.slice(0, 3).concat(fourth === 'taken' ? [fourthOn] : []));
      t.check('a like out to the store and not yet counted keeps its hold through a count that holds only the likes before it: with three likes left, after the third like the deck says none are left, with the limit banner up, a fourth is refused, and the day ends at 25 of 25',
        third === 'taken' && afterThird.hint.indexOf('0 of ') === 0 && afterThird.banner && fourth === 'refused' &&
          trioEnded === trioSpent.limit,
        (threeLeft ? '' : 'the deck never showed three likes left with somebody who has not liked us on top; ') +
        'the first like came to ' + first + ', the second to ' + second + ', the first write ' +
        (secondOut ? 'stored and counted at ' + firstCount + ' with the second out and held' : 'and the second never held') +
        '; the third like came to ' + third + ', and the deck then said "' + afterThird.hint + '", the banner ' +
        (afterThird.banner ? 'up' : 'down') + '; the fourth came to ' + fourth + '; the day ended at ' + trioEnded +
        ' of ' + trioSpent.limit);
      await h.closeBurst(p);

      // Two likes left, a pass made in another tab on the card on top, the
      // deck's like on it out, the next like pressed, and then a like spent on
      // another device: a like pressed now is refused, the count taken to hold
      // the like out, whose hold goes. That like then finds the pass on record
      // and writes no count, and the next like goes out after it, not yet
      // counted: a like pressed then must be refused too, and the day must end
      // at 25 of 25.
      const standLeft = await run.likesLeft(2, 3);
      const standRun = await run.stackOf();
      const standPassed = standLeft ? await run.swipedElsewhere(standRun[0], 'pass') : null;
      await run.holdWrites();
      const onStand = typeof standPassed === 'number' ? await run.likeAfresh(standRun[0]) : 'not pressed';
      const onStandOut = onStand === 'taken' && await run.writesAsked(1);
      const afterStand = onStandOut ? await run.likeAfresh(standRun[1]) : 'not pressed';
      const awayAt = afterStand === 'taken' ? await run.spentElsewhere() : null;
      const takenFor = typeof awayAt === 'number' ? await run.likeAfresh(standRun[2]) : 'not pressed';
      const standOut = takenFor === 'refused' && await run.writeGoes(false) && await run.writesAsked(2);
      const overStand = standOut ? await run.likeAfresh(standRun[2]) : 'not pressed';
      const atOverStand = await run.deckShows();
      await run.writesFree();
      const standSpent = await run.allLikesSpent();
      const standEnded = await run.endedAt([standRun[1]].concat(overStand === 'taken' ? [standRun[2]] : []));
      t.check('and a like whose write finds on record a pass, once a like spent on another device has been taken for it, leaves the like after it waiting for the count it did: with two likes left, a like pressed while that like is out and not yet counted is refused, the day ends at 25 of 25, and the session logs nothing',
        takenFor === 'refused' && overStand === 'refused' && standEnded === standSpent.limit &&
          standIn.errors.length === 0,
        (standLeft ? '' : 'the deck never showed two likes left, three cards, and somebody who has not liked us on top; ') +
        'the pass in another tab left ' + standPassed + ' stored, the like on its card came to ' + onStand +
        (onStandOut ? ', its write held' : '') + ', the next like to ' + afterStand + ', the like spent elsewhere left ' +
        awayAt + ' stored, and a like pressed then came to ' + takenFor + '; the first write ' +
        (standOut ? 'let through, the next out and held' : 'never let through') + ', and the like pressed then came to ' +
        overStand + ', the deck saying "' + atOverStand.hint + '", the banner ' + (atOverStand.banner ? 'up' : 'down') +
        '; the day ended at ' + standEnded + ' of ' + standSpent.limit +
        (standIn.errors.length ? '; logged ' + standIn.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);

      // Two likes left, a pass made in another tab on the card on top, the
      // deck's like on it out and held before the store, and the next like
      // pressed. The last like's check is held before it is answered, and the
      // first write let through: it finds the pass and writes no count. The
      // read its answer asks for is held, and the check let go then, answered
      // with 23 counted and the second like out. One like is left: the deck
      // must say so at that answer, and the last like must be taken, stored
      // and counted.
      const straddleLeft = await run.likesLeft(2, 3);
      const straddleRun = await run.stackOf();
      const straddlePassed = straddleLeft ? await run.swipedElsewhere(straddleRun[0], 'pass') : null;
      await run.holdWrites();
      await run.holdReads();
      const onStraddle = typeof straddlePassed === 'number' ? await run.likeAfresh(straddleRun[0]) : 'not pressed';
      const onStraddleOut = onStraddle === 'taken' && await run.writesAsked(1);
      const afterStraddle = onStraddleOut ? await run.likeAfresh(straddleRun[1]) : 'not pressed';
      let checkOut = false;
      let straddleAnswered = false;
      let atStraddleAnswer = null;
      let straddled = 'not pressed';
      if (afterStraddle === 'taken') {
        await run.holdNextCheck();
        await p.evaluate(function () { document.getElementById('deck-status').textContent = ''; });
        await p.keyboard.press('ArrowRight');
        checkOut = await run.checkHeld();
      }
      if (checkOut) {
        await run.holdNextRead();
        straddleAnswered = await run.writeGoes(false) && await run.readHeld();
      }
      if (straddleAnswered) {
        atStraddleAnswer = await run.deckShows();
        await run.checkGoes();
        straddled = await run.cameTo(straddleRun[2]);
      }
      const atStraddled = await run.deckShows();
      await run.readsFree();
      await run.writesFree();
      const straddleSpent = await run.allLikesSpent();
      const straddledStored = straddled === 'taken' ? await storedAction(p, mine, straddleRun[2]) : null;
      t.check('and a like whose write finds on record a pass gives its hold back as that answer comes: with two likes left, the deck says one is left at that answer, with no banner, and the last like, whose check was asked before that answer and answered after it, is taken and stored, the day ends at 25 of 25, and the session logs nothing',
        !!atStraddleAnswer && atStraddleAnswer.hint.indexOf('1 of ') === 0 && !atStraddleAnswer.banner &&
          straddled === 'taken' && straddledStored === 'like' && straddleSpent.likes === straddleSpent.limit &&
          !run.usedUp(atStraddled) && standIn.errors.length === 0,
        (straddleLeft ? '' : 'the deck never showed two likes left, three cards, and somebody who has not liked us on top; ') +
        'the pass in another tab left ' + straddlePassed + ' stored, the like on its card came to ' + onStraddle +
        (onStraddleOut ? ', its write held' : '') + ', the next like to ' + afterStraddle +
        (checkOut ? ', the last like\'s check held' : ', the last like\'s check never held') +
        (straddleAnswered ? ', the first write let through and the read its answer asks for held, the deck then saying "' +
          atStraddleAnswer.hint + '", the banner ' + (atStraddleAnswer.banner ? 'up' : 'down') : ', the first write never answered') +
        '; the last like came to ' + straddled + ', said ' + JSON.stringify(atStraddled.said) + ', toasts ' +
        JSON.stringify(atStraddled.toasts) + ', and was stored as ' + (straddledStored || 'nothing') + '; likes ' +
        straddleSpent.likes + ' of ' + straddleSpent.limit + ' spent' +
        (standIn.errors.length ? '; logged ' + standIn.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await standIn.context.close();
    }

    /* ---- a like found on record, there before the deck's like was checked ---- */

    // A like found on record goes with the first read asked for after its
    // answer, and that read's count says whether it stands in the place of the
    // deck's like: only a count that has reached that place holds a like made
    // elsewhere after the deck's like was checked. One made before is in the
    // count that check found, and stands in no place. The deck kept the place
    // all the same, and refused the last like with one left. Round 31's review
    // measured it with three likes left and a like made in another tab on the
    // card on top, 23 stored: the deck's like on that card and the next like
    // pressed, every write held, the first write found the like, the next was
    // stored and counted, its answer held, and the last like was refused at 24
    // of 25, the deck saying the day's likes were used up and to go Premium;
    // the day ended at 24. The deck's own like found on record went the same
    // way: a write the store had, which the deck was told had failed, its card
    // put back and liked again. A check asked for before that answer decides
    // nothing about it, since its count may be older than the like on record:
    // decided by that check as well as by the read, the likes after it were
    // lowered twice, and with two likes left a fourth like was taken, 26. Here
    // every write is held before the store and let through in turn, the first
    // of the last run then rejected as if its answer were lost, and in the
    // first run a third like's check and the read the first answer asks for
    // are held too. In a session of its own, for the cards; the run with four
    // cards goes first, while the deck still has them.
    const onRecord = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = onRecord.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      // Three likes left, and then a like made in another tab on the card on
      // top, 23 stored. The deck's like on that card goes out and is held
      // before the store, and the next like is pressed. A third like's check
      // is held before it is answered, and the first write let through: it
      // finds the like and writes no count. The read its answer asks for is
      // held, and the check let go then, answered with 23 counted. Asked for
      // before that answer, it decides nothing about the like found; the read
      // decides, once it is let go, and the deck must then say one like is
      // left. The third like, taken then if the check refused it, leaves none:
      // a like pressed with the second out and the third waiting its turn,
      // neither counted, must be refused, and the day must end at 25 of 25.
      const earlyLeft = await run.likesLeft(3, 3);
      const earlyRun = await run.stackOf();
      const likedEarly = earlyLeft ? await run.swipedElsewhere(earlyRun[0], 'like') : null;
      await run.holdWrites();
      await run.holdReads();
      const onEarly = typeof likedEarly === 'number' ? await run.likeAfresh(earlyRun[0]) : 'not pressed';
      const onEarlyOut = onEarly === 'taken' && await run.writesAsked(1);
      const afterEarly = onEarlyOut ? await run.likeAfresh(earlyRun[1]) : 'not pressed';
      let earlyCheckOut = false;
      let earlyAnswered = false;
      let straddledEarly = 'not pressed';
      if (afterEarly === 'taken') {
        await run.holdNextCheck();
        await p.evaluate(function () { document.getElementById('deck-status').textContent = ''; });
        await p.keyboard.press('ArrowRight');
        earlyCheckOut = await run.checkHeld();
      }
      if (earlyCheckOut) {
        await run.holdNextRead();
        earlyAnswered = await run.writeGoes(false) && await run.readHeld();
      }
      if (earlyAnswered) {
        await run.checkGoes();
        straddledEarly = await run.cameTo(earlyRun[2]);
      }
      // The read let go, and the next write out after it, held before the
      // store.
      await run.readsFree();
      const earlyRead = earlyAnswered && await run.writesAsked(2);
      const atEarlyRead = await run.deckShows();
      // One like is left once that read is in, or none if the check took it.
      const leftAtRead = straddledEarly === 'taken' ? 0 : 1;
      const thirdEarly = !earlyRead ? 'not pressed' : straddledEarly === 'taken' ? 'taken' : await run.likeAfresh(earlyRun[2]);
      const overEarlyOn = (await run.stackOf())[0] || '';
      const overEarly = thirdEarly === 'taken' && overEarlyOn ? await run.likeAfresh(overEarlyOn) : 'not pressed';
      await run.writesFree();
      const earlySpent = await run.allLikesSpent();
      const earlyEnded = await run.endedAt([earlyRun[1], earlyRun[2]].concat(overEarly === 'taken' ? [overEarlyOn] : []));
      t.check('a like whose write finds on record a like made in another tab before it was checked is decided by the first read asked for after its answer, not by a check asked for before it: with two likes left once that like is made, the deck says one is left once that read is in, the third like is taken, a fourth is refused, and the day ends at 25 of 25',
        earlyRead && atEarlyRead.hint.indexOf(leftAtRead + ' of ') === 0 && atEarlyRead.banner === (leftAtRead === 0) &&
          thirdEarly === 'taken' && overEarly === 'refused' && earlyEnded === earlySpent.limit,
        (earlyLeft ? '' : 'the deck never showed three likes left, three cards, and somebody who has not liked us on top; ') +
        'the like in another tab left ' + likedEarly + ' stored, the deck\'s like on its card came to ' + onEarly +
        (onEarlyOut ? ', its write held' : '') + ', the next like to ' + afterEarly +
        (earlyCheckOut ? ', the third like\'s check held' : ', the third like\'s check never held') +
        (earlyAnswered ? ', the first write let through with the read its answer asks for held, and the check let go came to ' +
          straddledEarly : ', the first write never answered') +
        '; with that read in the deck said "' + atEarlyRead.hint + '", the banner ' + (atEarlyRead.banner ? 'up' : 'down') +
        ', the third like came to ' + thirdEarly + ', a fourth to ' + overEarly + '; the day ended at ' + earlyEnded + ' of ' +
        earlySpent.limit);
      await h.closeBurst(p);

      // Three likes left, and then a like made in another tab on the card on
      // top: 23 stored, and the deck's like on that card checked against them.
      const beforeLeft = await run.likesLeft(3, 3);
      const beforeRun = await run.stackOf();
      const likedBefore = beforeLeft ? await run.swipedElsewhere(beforeRun[0], 'like') : null;
      await run.holdWrites();
      const onBefore = typeof likedBefore === 'number' ? await run.likeAfresh(beforeRun[0]) : 'not pressed';
      const onBeforeOut = onBefore === 'taken' && await run.writesAsked(1);
      const afterBefore = onBeforeOut ? await run.likeAfresh(beforeRun[1]) : 'not pressed';
      // The first write finds that like on record and writes no count, and the
      // second goes out after it, its answer held once it is stored and
      // counted.
      const beforeFound = afterBefore === 'taken' && await run.writeGoes(false);
      const afterBeforeCounted = beforeFound && await run.writesAsked(2) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const beforeCount = afterBeforeCounted ? await run.likesStored() : null;
      const lastAfterBefore = afterBeforeCounted ? await run.likeAfresh(beforeRun[2]) : 'not pressed';
      const atLastAfterBefore = await run.deckShows();
      await run.writesFree();
      const beforeSpent = await run.allLikesSpent();
      const lastAfterBeforeStored = lastAfterBefore === 'taken' ? await storedAction(p, mine, beforeRun[2]) : null;
      t.check('a like whose write finds on record a like made in another tab before it was checked leaves its place in the count empty: with two likes left once that like is made, the deck\'s like on the same card and the next like pressed, the last like, pressed once that next like is stored and counted and before it is answered, is taken and stored, and the day ends at 25 of 25',
        lastAfterBefore === 'taken' && lastAfterBeforeStored === 'like' && beforeSpent.likes === beforeSpent.limit &&
          !run.usedUp(atLastAfterBefore),
        (beforeLeft ? '' : 'the deck never showed three likes left, three cards, and somebody who has not liked us on top; ') +
        'the like in another tab left ' + likedBefore + ' stored, the deck\'s like on its card came to ' + onBefore +
        (onBeforeOut ? ', its write held' : '') + ', the next like to ' + afterBefore +
        (afterBeforeCounted ? ', stored and counted at ' + beforeCount + ' with its answer held' : ', never stored with its answer held') +
        '; the last like came to ' + lastAfterBefore + ', said ' + JSON.stringify(atLastAfterBefore.said) + ', toasts ' +
        JSON.stringify(atLastAfterBefore.toasts) + ', and was stored as ' + (lastAfterBeforeStored || 'nothing') + '; likes ' +
        beforeSpent.likes + ' of ' + beforeSpent.limit + ' spent');
      await h.closeBurst(p);

      // Three likes left, and the deck's like on the card on top stored and
      // counted, 23, with the deck told it failed: the card is put back on top.
      const ownLeft = await run.likesLeft(3, 3);
      const ownRun = await run.stackOf();
      await run.holdWrites();
      const unheard = ownLeft ? await run.likeAfresh(ownRun[0]) : 'not pressed';
      const ownPutBack = unheard === 'taken' && await run.writesAsked(1) && await run.writeStoredButFails() &&
        await becomes(p, function (uid) {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return !!card && card.dataset.uid === uid;
        }, ownRun[0]);
      const unheardCount = ownPutBack ? await run.likesStored() : null;
      // Liked again, that like finds its own first write on record and writes
      // no count, and the next like goes out after it, its answer held once it
      // is stored and counted.
      const ownAgain = ownPutBack ? await run.likeAfresh(ownRun[0]) : 'not pressed';
      const ownAgainOut = ownAgain === 'taken' && await run.writesAsked(2);
      const afterOwn = ownAgainOut ? await run.likeAfresh(ownRun[1]) : 'not pressed';
      const ownFound = afterOwn === 'taken' && await run.writeGoes(false);
      const afterOwnCounted = ownFound && await run.writesAsked(3) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const ownCount = afterOwnCounted ? await run.likesStored() : null;
      const lastAfterOwn = afterOwnCounted ? await run.likeAfresh(ownRun[2]) : 'not pressed';
      const atLastAfterOwn = await run.deckShows();
      await run.writesFree();
      const ownSpent = await run.allLikesSpent();
      const lastAfterOwnStored = lastAfterOwn === 'taken' ? await storedAction(p, mine, ownRun[2]) : null;
      t.check('and so does the deck\'s own like found on record, a write the store had and the deck was told had failed: with three likes left, its card liked again and the next like pressed, the last like, pressed once that next like is stored and counted and before it is answered, is taken and stored, the day ends at 25 of 25, and the session logs nothing',
        lastAfterOwn === 'taken' && lastAfterOwnStored === 'like' && ownSpent.likes === ownSpent.limit &&
          !run.usedUp(atLastAfterOwn) && onRecord.errors.length === 0,
        (ownLeft ? '' : 'the deck never showed three likes left, three cards, and somebody who has not liked us on top; ') +
        'the first like came to ' + unheard +
        (ownPutBack ? ', stored and counted at ' + unheardCount + ' with the deck told it failed and the card put back' : ', its card never put back') +
        '; liked again, it came to ' + ownAgain + (ownAgainOut ? ', its write held' : '') + ', the next like to ' + afterOwn +
        (afterOwnCounted ? ', stored and counted at ' + ownCount + ' with its answer held' : ', never stored with its answer held') +
        '; the last like came to ' + lastAfterOwn + ', said ' + JSON.stringify(atLastAfterOwn.said) + ', toasts ' +
        JSON.stringify(atLastAfterOwn.toasts) + ', and was stored as ' + (lastAfterOwnStored || 'nothing') + '; likes ' +
        ownSpent.likes + ' of ' + ownSpent.limit + ' spent' +
        (onRecord.errors.length ? '; logged ' + onRecord.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);

    } finally {
      await onRecord.context.close();
    }

    /* ---- a found pass, and the likes held behind it ---- */

    // A like whose write finds on record a pass, and writes no count, leaves
    // its place empty for every like held after it, not only the next. Round
    // 31's review found that no check failed with only the next like's count
    // lowered, which with three likes left refused the last like at 24 of 25.
    // And it leaves no place once a count has reached it while it waited its
    // turn: a like spent on another device stands in it. With the likes after
    // it lowered all the same, three likes left and a pass made in another tab
    // on the second card, three likes pressed with the first write held and a
    // like spent on another device, the first like stored and counted at 24,
    // the second finding the pass and the third out and not yet counted, a
    // fourth like was taken, and the day ended at 26. A like that finds on
    // record a super like, which spends from another counter, gives its hold
    // back as that answer comes, as a found pass does: round 31's review found
    // no check failing when only a pass on record gave it back. Here every
    // write is held before the store and let through in turn, and in the last
    // run the last like's check and the read the first answer asks for too.
    // In a session of its own, for the cards.
    const behind = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = behind.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      // Three likes left, a pass made in another tab on the card on top, and
      // on the card after it, whose like is answered before the run is read,
      // somebody who has not liked us either.
      const behindLeft = await run.likesLeft(3, 3, 2);
      const behindRun = await run.stackOf();
      const behindPassed = behindLeft ? await run.swipedElsewhere(behindRun[0], 'pass') : null;
      await run.holdWrites();
      const onBehind = typeof behindPassed === 'number' ? await run.likeAfresh(behindRun[0]) : 'not pressed';
      const onBehindOut = onBehind === 'taken' && await run.writesAsked(1);
      const nextBehind = onBehindOut ? await run.likeAfresh(behindRun[1]) : 'not pressed';
      const thirdBehind = nextBehind === 'taken' ? await run.likeAfresh(behindRun[2]) : 'not pressed';
      // The first write finds the pass and writes no count, the second is
      // stored and counted, and the third is stored and counted, its answer
      // held.
      const behindCounted = thirdBehind === 'taken' && await run.writeGoes(false) && await run.writesAsked(2) &&
        await run.writeGoes(false) && await run.writesAsked(3) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const behindCount = behindCounted ? await run.likesStored() : null;
      const lastBehindOn = (await run.stackOf())[0] || '';
      const lastBehind = behindCounted && lastBehindOn ? await run.likeAfresh(lastBehindOn) : 'not pressed';
      const atLastBehind = await run.deckShows();
      await run.writesFree();
      const behindSpent = await run.allLikesSpent();
      const lastBehindStored = lastBehind === 'taken' ? await storedAction(p, mine, lastBehindOn) : null;
      t.check('a like whose write finds on record a pass leaves its place empty for every like held after it: with three likes left and the next two likes pressed behind it, the last like, pressed once the third like is stored and counted and before it is answered, is taken and stored, and the day ends at 25 of 25',
        lastBehind === 'taken' && lastBehindStored === 'like' && behindSpent.likes === behindSpent.limit &&
          !run.usedUp(atLastBehind),
        (behindLeft ? '' : 'the deck never showed three likes left, three cards, and two people who have not liked us on top; ') +
        'the pass in another tab left ' + behindPassed + ' stored, the like on its card came to ' + onBehind +
        (onBehindOut ? ', its write held' : '') + ', the next likes to ' + nextBehind + ' and ' + thirdBehind +
        (behindCounted ? ', the third stored and counted at ' + behindCount + ' with its answer held' : ', the third never stored with its answer held') +
        '; the last like came to ' + lastBehind + ', said ' + JSON.stringify(atLastBehind.said) + ', toasts ' +
        JSON.stringify(atLastBehind.toasts) + ', and was stored as ' + (lastBehindStored || 'nothing') + '; likes ' +
        behindSpent.likes + ' of ' + behindSpent.limit + ' spent');
      await h.closeBurst(p);

      // Three likes left, and a pass made in another tab on the second card.
      // Three likes pressed with the first write held, and a like spent on
      // another device: 23 stored.
      const waitLeft = await run.likesLeft(3, 3);
      const waitRun = await run.stackOf();
      const waitPassed = waitLeft ? await run.swipedElsewhere(waitRun[1], 'pass') : null;
      await run.holdWrites();
      const firstWait = typeof waitPassed === 'number' ? await run.likeAfresh(waitRun[0]) : 'not pressed';
      const firstWaitOut = firstWait === 'taken' && await run.writesAsked(1);
      const onWait = firstWaitOut ? await run.likeAfresh(waitRun[1]) : 'not pressed';
      const thirdWait = onWait === 'taken' ? await run.likeAfresh(waitRun[2]) : 'not pressed';
      const waitAway = thirdWait === 'taken' ? await run.spentElsewhere() : null;
      // The first write is stored and counted, 24, the second finds the pass
      // and writes no count, and the third goes out after it and is held
      // before the store.
      const waitOut = typeof waitAway === 'number' && await run.writeGoes(false) && await run.writesAsked(2) &&
        await run.writeGoes(false) && await run.writesAsked(3);
      const waitCount = waitOut ? await run.likesStored() : null;
      const overWaitOn = (await run.stackOf())[0] || '';
      const overWait = waitOut && overWaitOn ? await run.likeAfresh(overWaitOn) : 'not pressed';
      const atOverWait = await run.deckShows();
      await run.writesFree();
      const waitSpent = await run.allLikesSpent();
      const waitEnded = await run.endedAt([waitRun[0], waitRun[2]].concat(overWait === 'taken' ? [overWaitOn] : []));
      t.check('and leaves no place at all once a like spent on another device has reached its place in the count while it waited its turn: with three likes left, a like pressed while the like after it is out and not yet counted is refused, the day ends at 25 of 25, and the session logs nothing',
        overWait === 'refused' && waitEnded === waitSpent.limit && behind.errors.length === 0,
        (waitLeft ? '' : 'the deck never showed three likes left, three cards, and somebody who has not liked us on top; ') +
        'the pass in another tab left ' + waitPassed + ' stored, the first like came to ' + firstWait +
        (firstWaitOut ? ', its write held' : '') + ', the like on the card passed to ' + onWait + ', the third like to ' +
        thirdWait + ', the like spent elsewhere left ' + waitAway + ' stored; the writes ' +
        (waitOut ? 'let through to the third, out and held, with ' + waitCount + ' stored' : 'never let through to the third') +
        '; the like pressed then came to ' + overWait + ', the deck saying "' + atOverWait.hint + '", the banner ' +
        (atOverWait.banner ? 'up' : 'down') + '; the day ended at ' + waitEnded + ' of ' + waitSpent.limit +
        (behind.errors.length ? '; logged ' + behind.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
      // Two likes left, a super like made in another tab on the card on top,
      // the deck's like on it out and held before the store, and the next like
      // pressed. The last like's check is held before it is answered, and the
      // first write let through: it finds the super like and writes no count.
      // The read its answer asks for is held, and the check let go then,
      // answered with 23 likes counted and the second like out. One like is
      // left: the deck must say so at that answer, and the last like must be
      // taken, stored and counted.
      const superLeft = await run.likesLeft(2, 3);
      const superRun = await run.stackOf();
      const superMade = superLeft ? await run.swipedElsewhere(superRun[0], 'super') : null;
      await run.holdWrites();
      await run.holdReads();
      const onSuper = typeof superMade === 'number' ? await run.likeAfresh(superRun[0]) : 'not pressed';
      const onSuperOut = onSuper === 'taken' && await run.writesAsked(1);
      const afterSuper = onSuperOut ? await run.likeAfresh(superRun[1]) : 'not pressed';
      let superCheckOut = false;
      let superAnswered = false;
      let atSuperAnswer = null;
      let overSuper = 'not pressed';
      if (afterSuper === 'taken') {
        await run.holdNextCheck();
        await p.evaluate(function () { document.getElementById('deck-status').textContent = ''; });
        await p.keyboard.press('ArrowRight');
        superCheckOut = await run.checkHeld();
      }
      if (superCheckOut) {
        await run.holdNextRead();
        superAnswered = await run.writeGoes(false) && await run.readHeld();
      }
      if (superAnswered) {
        atSuperAnswer = await run.deckShows();
        await run.checkGoes();
        overSuper = await run.cameTo(superRun[2]);
      }
      const atOverSuper = await run.deckShows();
      await run.readsFree();
      await run.writesFree();
      const superSpent = await run.allLikesSpent();
      const overSuperStored = overSuper === 'taken' ? await storedAction(p, mine, superRun[2]) : null;
      t.check('and a like whose write finds on record a super like, which spends from another counter, gives its hold back as that answer comes, as a found pass does: with two likes left, the deck says one is left at that answer, with no banner, and the last like, whose check was asked before that answer and answered after it, is taken and stored, the day ends at 25 of 25, and the session logs nothing',
        !!atSuperAnswer && atSuperAnswer.hint.indexOf('1 of ') === 0 && !atSuperAnswer.banner &&
          overSuper === 'taken' && overSuperStored === 'like' && superSpent.likes === superSpent.limit &&
          !run.usedUp(atOverSuper) && behind.errors.length === 0,
        (superLeft ? '' : 'the deck never showed two likes left, three cards, and somebody who has not liked us on top; ') +
        'the super like in another tab left ' + superMade + ' likes stored, the like on its card came to ' + onSuper +
        (onSuperOut ? ', its write held' : '') + ', the next like to ' + afterSuper +
        (superCheckOut ? ', the last like\'s check held' : ', the last like\'s check never held') +
        (superAnswered ? ', the first write let through and the read its answer asks for held, the deck then saying "' +
          atSuperAnswer.hint + '", the banner ' + (atSuperAnswer.banner ? 'up' : 'down') : ', the first write never answered') +
        '; the last like came to ' + overSuper + ', said ' + JSON.stringify(atOverSuper.said) + ', toasts ' +
        JSON.stringify(atOverSuper.toasts) + ', and was stored as ' + (overSuperStored || 'nothing') + '; likes ' +
        superSpent.likes + ' of ' + superSpent.limit + ' spent' +
        (behind.errors.length ? '; logged ' + behind.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await behind.context.close();
    }

    /* ---- a like found on record, the read after its answer failing ---- */

    // The first read asked for after a found like's answer that is applied
    // decides it, and the next write must not go out before that read is in:
    // one asked for once the next like is counted takes that like for one
    // standing in the found like's place. The deck waited for one read only,
    // and a read that fails gives nothing back. Round 31's review measured it
    // on the demo store with three likes left and a like made in another tab
    // on the card on top, 23 stored: the deck's like on that card and the next
    // like pressed, every write held, the first write found the like, the
    // read its answer asked for was rejected once, the next like was stored
    // and counted at 24, its answer held, and the last like was refused at 24
    // of 25, the deck saying the day's likes were used up and to go Premium;
    // the day ended at 24. A super like found on record for a super like is
    // decided the same way, and no check held it: with its hold kept until a
    // read gave it back, as a like on record for a like used to be, the last
    // super like was refused at 4 of 5. Here every write is held before the
    // store and let through in turn, and in the first run the read the first
    // answer asks for, and the one after it, are rejected. In a session of
    // its own, for the cards; the second run is on Premium.
    const unread = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = unread.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);

      // Three likes left, and then a like made in another tab on the card on
      // top: 23 stored, and the deck's like on that card checked against
      // them. Its write goes out and is held before the store, and the next
      // like is pressed. The first write finds that like on record and writes
      // no count, and the read its answer asks for is rejected, and so is the
      // one after it. The deck must say one like is left by the time the next
      // write goes out; that write is stored and counted, 24, its answer
      // held, and the last like must be taken, stored, and the day must end
      // at 25 of 25.
      const unreadLeft = await run.likesLeft(3, 3);
      const unreadRun = await run.stackOf();
      const likedUnread = unreadLeft ? await run.swipedElsewhere(unreadRun[0], 'like') : null;
      await run.holdWrites();
      await run.holdReads();
      const onUnread = typeof likedUnread === 'number' ? await run.likeAfresh(unreadRun[0]) : 'not pressed';
      const onUnreadOut = onUnread === 'taken' && await run.writesAsked(1);
      const afterUnread = onUnreadOut ? await run.likeAfresh(unreadRun[1]) : 'not pressed';
      if (afterUnread === 'taken') {
        await run.failReads(2);
        await run.holdNextRead();
      }
      const unreadFound = afterUnread === 'taken' && await run.writeGoes(false);
      const thirdHeld = unreadFound && await run.readHeld();
      const outWhileHeld = thirdHeld && await run.writesAskedWithin(2, 1000);
      const unreadFailed = await run.readsFailed();
      if (thirdHeld) await run.readGoes();
      const afterUnreadOut = thirdHeld && await run.writesAsked(2);
      const atAfterUnreadOut = await run.deckShows();
      const afterUnreadCounted = afterUnreadOut && await run.writeGoes(true) && await run.writeAnswerHeld();
      const unreadCount = afterUnreadCounted ? await run.likesStored() : null;
      const lastAfterUnread = afterUnreadCounted ? await run.likeAfresh(unreadRun[2]) : 'not pressed';
      const atLastAfterUnread = await run.deckShows();
      await run.readsFree();
      await run.writesFree();
      const unreadSpent = await run.allLikesSpent();
      const lastAfterUnreadStored = lastAfterUnread === 'taken' ? await storedAction(p, mine, unreadRun[2]) : null;
      t.check('a like whose write finds on record a like made in another tab before it was checked is decided before the next write goes out, though the read its answer asks for fails: with two likes left once that like is made, and that read and the one after it rejected and the next held, the next like waits for that read and the deck says one is left as it goes out, and the last like, pressed once that next like is stored and counted and before it is answered, is taken and stored, the day ends at 25 of 25, and the session logs nothing',
        afterUnreadOut && !outWhileHeld && unreadFailed === 2 && atAfterUnreadOut.hint.indexOf('1 of ') === 0 && !atAfterUnreadOut.banner &&
          lastAfterUnread === 'taken' && lastAfterUnreadStored === 'like' && unreadSpent.likes === unreadSpent.limit &&
          !run.usedUp(atLastAfterUnread) && unread.errors.length === 0,
        (unreadLeft ? '' : 'the deck never showed three likes left, three cards, and somebody who has not liked us on top; ') +
        'the like in another tab left ' + likedUnread + ' stored, the deck\'s like on its card came to ' + onUnread +
        (onUnreadOut ? ', its write held' : '') + ', the next like to ' + afterUnread +
        (unreadFound ? ', the first write let through' : ', the first write never let through') +
        (thirdHeld ? ', the read after the rejected ones held' + (outWhileHeld ? ' and the next write asked for while it was' : '') : ', no third read held') +
        (afterUnreadOut ? ', the next out with ' + (unreadFailed === 1 ? '1 read' : unreadFailed + ' reads') + ' rejected, the deck then saying "' +
          atAfterUnreadOut.hint + '", the banner ' + (atAfterUnreadOut.banner ? 'up' : 'down') : ', the next never out') +
        (afterUnreadCounted ? ', stored and counted at ' + unreadCount + ' with its answer held' : ', never stored with its answer held') +
        '; the last like came to ' + lastAfterUnread + ', said ' + JSON.stringify(atLastAfterUnread.said) + ', toasts ' +
        JSON.stringify(atLastAfterUnread.toasts) + ', and was stored as ' + (lastAfterUnreadStored || 'nothing') + '; likes ' +
        unreadSpent.likes + ' of ' + unreadSpent.limit + ' spent' +
        (unread.errors.length ? '; logged ' + unread.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);

      // Premium, three super likes left, and then a super like made in
      // another tab on the card on top: 3 stored, and the deck's super like
      // on that card checked against them. Its write goes out and is held
      // before the store, and the next super like is pressed. The first write
      // finds that super like on record and writes no count, and the next is
      // stored and counted, 4, its answer held. One is left: the last super
      // like must be taken and stored, and the day must end at 5 of 5.
      const superLeft = await run.superLikesLeft(3, 3);
      const superRun = await run.stackOf();
      const superMade = superLeft ? await run.swipedElsewhere(superRun[0], 'super') : null;
      const superMadeCount = typeof superMade === 'number' ? await run.superLikesStored() : null;
      await run.holdWrites();
      const onSuper = typeof superMade === 'number' ? await run.superAfresh(superRun[0]) : 'not pressed';
      const onSuperOut = onSuper === 'taken' && await run.writesAsked(1);
      const afterSuper = onSuperOut ? await run.superAfresh(superRun[1]) : 'not pressed';
      const superFound = afterSuper === 'taken' && await run.writeGoes(false);
      const afterSuperCounted = superFound && await run.writesAsked(2) && await run.writeGoes(true) &&
        await run.writeAnswerHeld();
      const superCount = afterSuperCounted ? await run.superLikesStored() : null;
      const lastSuper = afterSuperCounted ? await run.superAfresh(superRun[2]) : 'not pressed';
      const atLastSuper = await run.deckShows();
      await run.writesFree();
      const superSpent = await run.allSuperLikesSpent();
      const lastSuperStored = lastSuper === 'taken' ? await storedAction(p, mine, superRun[2]) : null;
      t.check('and a super like whose write finds on record a super like made in another tab before it was checked leaves its place empty too: on Premium, with two super likes left once that super like is made, the deck\'s super like on the same card and the next pressed, the last super like, pressed once that next one is stored and counted and before it is answered, is taken and stored, the day ends at 5 of 5, and the session logs nothing',
        lastSuper === 'taken' && lastSuperStored === 'super' && superSpent.superLikes === superSpent.limit &&
          !run.superUsedUp(atLastSuper) && unread.errors.length === 0,
        (superLeft ? '' : 'the deck never showed three super likes left on Premium, three cards, and somebody who has not liked us on top; ') +
        'the super like in another tab left ' + superMadeCount + ' stored, the deck\'s super like on its card came to ' + onSuper +
        (onSuperOut ? ', its write held' : '') + ', the next super like to ' + afterSuper +
        (afterSuperCounted ? ', stored and counted at ' + superCount + ' with its answer held' : ', never stored with its answer held') +
        '; the last super like came to ' + lastSuper + ', the deck saying "' + atLastSuper.superHint + '", said ' +
        JSON.stringify(atLastSuper.said) + ', toasts ' + JSON.stringify(atLastSuper.toasts) + ', and was stored as ' +
        (lastSuperStored || 'nothing') + '; super likes ' + superSpent.superLikes + ' of ' + superSpent.limit + ' spent' +
        (unread.errors.length ? '; logged ' + unread.errors.slice(0, 3).join(' | ') : ''));
      await h.closeBurst(p);
    } finally {
      await unread.context.close();
    }

    /* ---- the hint while the super likes' read has failed ---- */

    // A budget the store could not give is a guess (dashboard.js
    // `estimatedBudget`) whose limit is Infinity, and the hint drew the super
    // likes' guess with the likes' read answered. Measured in demo mode at
    // 390x844 and at 1280x800, the seeded free account was told "25 of 25
    // likes left today · unlimited super likes · Free plan" after a super
    // like whose own read failed, and "24 of 25 likes left today · unlimited
    // super likes · Free plan" after a like whose own read was answered while
    // the deck's full reads failed. Round 31's review saw the second at
    // 390x844, as "0 of 25 likes left today · unlimited super likes". Here
    // each of those two writes is held before the store, so the hint stays as
    // the press left it until it is read, and every text the hint takes is
    // kept.
    // In a session of its own, because it spends a super like and a like.
    const guessed = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = guessed.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const run = heldLikes(p, ctx.base, mine);
      const hint = function () {
        return p.evaluate(function () { return (document.getElementById('usage-hint').textContent || '').trim(); });
      };
      // Three likes left, the free plan's one super like, and on top three
      // people who have not liked us, so no match overlay goes up.
      const guessLeft = await run.likesLeft(3, 3, 3);
      const guessRun = await run.stackOf();
      await p.evaluate(function () {
        const el = document.getElementById('usage-hint');
        window.__zcHints = [];
        new MutationObserver(function () { window.__zcHints.push((el.textContent || '').trim()); })
          .observe(el, { childList: true, characterData: true, subtree: true });
      });

      // The super like's own read rejected, as a read the connection dropped
      // under is. Once its write is let go, the read after it answers.
      await p.evaluate(function () {
        const store = window.ZC.store;
        const canSpend = store.canSpend;
        window.__zcSuperRead = canSpend;
        store.canSpend = function (uid, field) {
          if (field === 'superLikes') return Promise.reject(new Error('e2e: the connection dropped before the super likes were read'));
          return canSpend.apply(store, arguments);
        };
      });
      await run.holdWrites();
      const superGuess = guessLeft ? await run.superAfresh(guessRun[0]) : 'not pressed';
      const superOut = superGuess === 'taken' && await run.writesAsked(1);
      const atSuperGuess = await hint();
      await p.evaluate(function () {
        window.ZC.store.canSpend = window.__zcSuperRead;
        delete window.__zcSuperRead;
      });
      await run.writesFree();
      const superBack = superOut && await becomes(p, function () {
        return / · 0 super likes left · /.test(document.getElementById('usage-hint').textContent || '');
      });
      const atSuperBack = await hint();

      // Then every full read rejected: a pass's, which comes before its write,
      // and the like after it checked by its own read, which is answered.
      await run.holdReads();
      await run.failReads(100);
      if (superBack) await p.keyboard.press('ArrowLeft');
      const passStored = superBack && await movedOff(p, guessRun[1]) ? await storedAction(p, mine, guessRun[1]) : null;
      const atPass = await hint();
      await run.holdWrites();
      const likeGuess = passStored === 'pass' ? await run.likeAfresh(guessRun[2]) : 'not pressed';
      const likeOut = likeGuess === 'taken' && await run.writesAsked(1);
      const atLikeGuess = await hint();
      const guessFailed = await run.readsFailed();
      await run.readsFree();
      await run.writesFree();
      const likeBack = likeOut && await becomes(p, function () {
        return / · 0 super likes left · /.test(document.getElementById('usage-hint').textContent || '');
      });
      const atLikeBack = await hint();
      const guessHints = await p.evaluate(function () { return window.__zcHints.slice(); });
      t.check('a free account\'s hint never calls its super likes unlimited while their read has failed: with three likes left, after a super like whose own read failed and after a like whose own read was answered while every full read failed, it says the likes left and the plan, and the super likes left only once a read answers for them',
        superOut && /^3 of \d+ likes left today · Free plan$/.test(atSuperGuess) &&
          /^3 of \d+ likes left today · 0 super likes left · Free plan$/.test(atSuperBack) &&
          atPass === 'Drag a card, tap a button, or use the arrow keys.' && guessFailed > 0 && likeOut &&
          /^2 of \d+ likes left today · Free plan$/.test(atLikeGuess) &&
          /^2 of \d+ likes left today · 0 super likes left · Free plan$/.test(atLikeBack) &&
          !guessHints.some(function (text) { return /unlimited/i.test(text); }) && guessed.errors.length === 0,
        (guessLeft ? '' : 'the deck never showed three likes left with three people who have not liked us on top; ') +
        'the super like came to ' + superGuess + (superOut ? ', its write held' : '') + ', the hint then "' + atSuperGuess +
        '", after its write "' + atSuperBack + '"; after the pass "' + atPass + '" with ' + guessFailed +
        ' full read(s) rejected; the like came to ' + likeGuess + (likeOut ? ', its write held' : '') + ', the hint then "' +
        atLikeGuess + '", after its write "' + atLikeBack + '"; every hint ' + JSON.stringify(guessHints) +
        (guessed.errors.length ? '; logged ' + guessed.errors.slice(0, 3).join(' | ') : ''));

      // Premium's super likes are counted too, five a day, so its guess is as
      // wrong. The same account, on Premium with two super likes left, the
      // super like's own read rejected and its write held as above.
      const premiumLeft = await run.superLikesLeft(2, 1);
      const premiumRun = await run.stackOf();
      await p.evaluate(function () {
        const el = document.getElementById('usage-hint');
        window.__zcHints = [];
        new MutationObserver(function () { window.__zcHints.push((el.textContent || '').trim()); })
          .observe(el, { childList: true, characterData: true, subtree: true });
        const store = window.ZC.store;
        const canSpend = store.canSpend;
        window.__zcSuperRead = canSpend;
        store.canSpend = function (uid, field) {
          if (field === 'superLikes') return Promise.reject(new Error('e2e: the connection dropped before the super likes were read'));
          return canSpend.apply(store, arguments);
        };
      });
      await run.holdWrites();
      const premiumGuess = premiumLeft ? await run.superAfresh(premiumRun[0]) : 'not pressed';
      const premiumOut = premiumGuess === 'taken' && await run.writesAsked(1);
      const atPremiumGuess = await hint();
      await p.evaluate(function () {
        window.ZC.store.canSpend = window.__zcSuperRead;
        delete window.__zcSuperRead;
      });
      await run.writesFree();
      const premiumBack = premiumOut && await becomes(p, function () {
        return / · 1 super like left · /.test(document.getElementById('usage-hint').textContent || '');
      });
      const atPremiumBack = await hint();
      const premiumHints = await p.evaluate(function () { return window.__zcHints.slice(); });
      t.check('and nor does a Premium account\'s: with two super likes left, after a super like whose own read failed, it says its likes are unlimited and its plan, and the super like left once a read answers for it',
        premiumOut && atPremiumGuess === 'Unlimited likes · Premium' && premiumBack &&
          atPremiumBack === 'Unlimited likes · 1 super like left · Premium' &&
          !premiumHints.some(function (text) { return /unlimited super/i.test(text); }) && guessed.errors.length === 0,
        (premiumLeft ? '' : 'the deck never showed two super likes left on Premium; ') + 'the super like came to ' + premiumGuess +
        (premiumOut ? ', its write held' : '') + ', the hint then "' + atPremiumGuess + '", after its write "' + atPremiumBack +
        '"; every hint ' + JSON.stringify(premiumHints) +
        (guessed.errors.length ? '; logged ' + guessed.errors.slice(0, 3).join(' | ') : ''));
    } finally {
      await guessed.context.close();
    }

    // Two decks open at once. Each built a swipe's learning on the copy of the
    // affinity table it loaded with and saved that over the stored one, so a
    // deck opened before another tab's like wiped what the like had taught:
    // measured, the stored like count went back to 0 on the other deck's next
    // pass. It is built on the table the swipe's own re-read holds now. In a
    // session of its own, because it spends a like and passes cards.
    const twin = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const first = twin.page;
      await h.signIn(first, ctx.base);
      const owner = await first.evaluate(function () { return window.ZC.auth.current.uid; });
      const second = twin.watch(await twin.context.newPage());
      await second.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await second.waitForSelector('#deck-stack .swipe-card');
      const learned = function (tab, test) {
        return tab.evaluate(async function (args) {
          const read = function () {
            return window.ZC.store.getUser(args.uid).then(function (doc) {
              const table = (doc && doc.learning) || {};
              return { likes: table.likeCount || 0, passes: table.passCount || 0 };
            });
          };
          let now = await read();
          for (let i = 0; i < 50 && args.want && !(now.likes === args.want.likes && now.passes === args.want.passes); i += 1) {
            await new Promise(function (r) { setTimeout(r, 100); });
            now = await read();
          }
          return now;
        }, { uid: owner, want: test || null });
      };
      const before = await learned(first);
      await first.bringToFront();
      const liked = (await topCard(first)).uid;
      await h.pressDeckKey(first, 'ArrowRight', await h.topCardName(first));
      await h.closeBurst(first);
      const afterLike = await learned(first, { likes: before.likes + 1, passes: before.passes });
      // The other deck still has that card on top: a press on it is told the
      // like stands and teaches nothing. The pass after it is its own.
      await second.bringToFront();
      for (let i = 0; i < 3 && (await topCard(second)).uid === liked; i += 1) {
        await h.pressDeckKey(second, 'ArrowLeft', await h.topCardName(second));
        await h.closeBurst(second);
      }
      const passedOwn = (await topCard(second)).uid;
      await h.pressDeckKey(second, 'ArrowLeft', await h.topCardName(second));
      const afterPass = await learned(second, { likes: before.likes + 1, passes: before.passes + 1 });
      t.check('a deck opened before another tab\'s like builds its own swipe on what that like taught, rather than over it',
        afterLike.likes === before.likes + 1 && passedOwn !== liked && passedOwn !== '' &&
          afterPass.likes === before.likes + 1 && afterPass.passes === before.passes + 1 && twin.errors.length === 0,
        JSON.stringify({ before: before, afterLike: afterLike, afterPass: afterPass, errors: twin.errors.slice(0, 3) }));
    } finally {
      await twin.context.close();
    }

    // Two decks open at once liking the same card, the first deck's write
    // still waiting its turn as the second deck's goes through. The second
    // deck's note took the first one's place and was forgotten as its write
    // was answered, so the first deck's write found nothing noted and was told
    // the like on record was its own (`replayed`): it said nothing, where it
    // used to say the like stood, and taught the like a second time. Round 32
    // measured it here: the learning map's like count 0, 1 after the second
    // deck and 2 after the first, each of the card's six interests 0.15 and
    // then 0.2775, one like stored and counted. The first deck's writes are
    // held until the second deck has taught its like. In a session of its own,
    // since it spends a like, and with nobody's like waiting on the account.
    const paired = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const first = paired.page;
      await h.signIn(first, ctx.base);
      const mine = await first.evaluate(function () {
        const uid = window.ZC.auth.current.uid;
        const key = window.ZC.store.KEYS.swipes;
        const swipes = JSON.parse(localStorage.getItem(key) || '{}');
        Object.keys(swipes).forEach(function (id) {
          if (swipes[id] && swipes[id].to === uid) delete swipes[id];
        });
        localStorage.setItem(key, JSON.stringify(swipes));
        return window.ZC.store.updateUser(uid, {
          usage: { date: window.ZC.util.todayKey(), likes: 20, superLikes: 0, rewinds: 0 }
        }).then(function () { return uid; });
      });
      await first.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await first.waitForSelector('#deck-stack .swipe-card');
      const second = paired.watch(await paired.context.newPage());
      await second.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await second.waitForSelector('#deck-stack .swipe-card');
      const fiveLeft = function () {
        return /^5 of 25 likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
      };
      const ready = (await becomes(first, fiveLeft)) && (await becomes(second, fiveLeft));
      // The like stored on the card, the count, and the likes the learning
      // map has been taught, read straight out of a tab's storage. Another
      // tab's writes reach it a moment after they are made.
      const storedOn = function (tab, uid) {
        return tab.evaluate(function (args) {
          const store = window.ZC.store;
          const swipe = JSON.parse(localStorage.getItem(store.KEYS.swipes) || '{}')[args.me + '_' + args.uid];
          const account = JSON.parse(localStorage.getItem(store.KEYS.users) || '{}')[args.me] || {};
          return {
            stored: swipe ? swipe.action : null,
            counted: (account.usage || {}).likes,
            taught: (account.learning || {}).likeCount || 0
          };
        }, { me: mine, uid: uid });
      };
      const card = await topCard(first);
      const same = (await topCard(second)).uid === card.uid;
      // The first deck's writes wait for the gate, its toasts are recorded as
      // they are raised, and its saves of the learning map are counted.
      await first.evaluate(function () {
        const store = window.ZC.store;
        const real = store.recordSwipe;
        const gate = new Promise(function (resolve) { window.__zcLetThrough = resolve; });
        window.__zcAnswered = 0;
        store.recordSwipe = function () {
          const args = arguments;
          return gate.then(function () { return real.apply(store, args); }).then(function (answer) {
            window.__zcAnswered += 1;
            return answer;
          }, function (err) {
            window.__zcAnswered += 1;
            throw err;
          });
        };
        const save = store.saveLearning;
        window.__zcLearned = 0;
        store.saveLearning = function () {
          window.__zcLearned += 1;
          return save.apply(store, arguments);
        };
        window.__zcToasts = [];
        new window.MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              if (node.classList && node.classList.contains('toast')) window.__zcToasts.push((node.textContent || '').trim());
            });
          });
        }).observe(document.body, { childList: true, subtree: true });
      });
      const before = await storedOn(first, card.uid);
      await first.bringToFront();
      await first.keyboard.press('ArrowRight');
      const firstMoved = await movedOff(first, card.uid);
      const firstSaid = ((await first.textContent('#deck-status')) || '').split('.')[0];
      await second.bringToFront();
      await second.keyboard.press('ArrowRight');
      const secondMoved = await movedOff(second, card.uid);
      const secondSaid = ((await second.textContent('#deck-status')) || '').split('.')[0];
      const taughtThere = await becomes(second, function (args) {
        const account = JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users) || '{}')[args.me] || {};
        return ((account.learning || {}).likeCount || 0) >= args.taught;
      }, { me: mine, taught: before.taught + 1 });
      const afterSecond = await storedOn(second, card.uid);
      // And the first deck's storage has them before its write goes on.
      await first.bringToFront();
      const seen = await becomes(first, function (args) {
        const store = window.ZC.store;
        const swipe = JSON.parse(localStorage.getItem(store.KEYS.swipes) || '{}')[args.me + '_' + args.uid];
        const account = JSON.parse(localStorage.getItem(store.KEYS.users) || '{}')[args.me] || {};
        return !!swipe && ((account.learning || {}).likeCount || 0) >= args.taught;
      }, { me: mine, uid: card.uid, taught: before.taught + 1 });
      await first.evaluate(function () { window.__zcLetThrough(); });
      // Done once the first deck has said what stands or taught the like, and
      // a second after, for a save that would follow.
      const answered = await becomes(first, function () {
        return window.__zcAnswered === 1 && (window.__zcToasts.length > 0 || window.__zcLearned > 0);
      });
      await first.waitForTimeout(1000);
      const after = await storedOn(first, card.uid);
      const deck = await first.evaluate(function () {
        return {
          toasts: window.__zcToasts.slice(),
          learned: window.__zcLearned,
          hint: (document.getElementById('usage-hint').textContent || '').split(' · ')[0]
        };
      });
      const stood = deck.toasts.length === 1 &&
        /^You had already liked .+ — that decision stands, and this one was not counted\.$/.test(deck.toasts[0]);
      t.check('two decks liking the same card at once store, count and teach the like once, and the deck whose write came second says it stood',
        ready && same && firstMoved && secondMoved && /^Liked /.test(firstSaid) && /^Liked /.test(secondSaid) && taughtThere && seen &&
          afterSecond.stored === 'like' && afterSecond.counted === 21 && afterSecond.taught === before.taught + 1 && answered &&
          stood && deck.learned === 0 && after.stored === 'like' && after.counted === 21 && after.taught === before.taught + 1 &&
          /^4 of 25 likes left today/.test(deck.hint) && paired.errors.length === 0,
        (ready ? '' : 'the decks never both showed 5 of 25 left; ') + (same ? '' : 'the decks dealt different cards; ') +
          'said ' + JSON.stringify([firstSaid, secondSaid]) + '; after the second deck ' + afterSecond.stored + ', counted ' +
          afterSecond.counted + ', taught ' + (afterSecond.taught - before.taught) + (seen ? '' : ', not yet in the first deck\'s storage') +
          '; after the first, ' + after.stored +
          ', counted ' + after.counted + ', taught ' + (after.taught - before.taught) + ', the first deck saved the map ' +
          deck.learned + ' time(s), toasted ' + JSON.stringify(deck.toasts) + ', "' + deck.hint + '"' +
          (paired.errors.length ? '; logged ' + paired.errors.slice(0, 2).join(' | ') : ''));
    } finally {
      await paired.context.close();
    }

    /* ---- "Check again" after the filters are widened in another tab ---- */

    // The deck ranks with the preferences in its own copy of the account, and
    // it kept the copy it loaded with. With the age range narrowed to 18 in
    // Settings in another tab, the deck reloaded empty, and the range widened
    // to 100 there, its own "Check again" went on saying "That is everyone
    // for now", where a reload of the same tab dealt the deck. Settings tells
    // no other tab about a discovery save, and a save on another device
    // could not, so the deck has to read the account again by itself. In a
    // session of its own, because it changes the account's filters, and the
    // checks after it its birthdate, and its block list through a demo reset.
    const widened = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const deckTab = widened.page;
      await h.signIn(deckTab, ctx.base);
      const settingsTab = widened.watch(await widened.context.newPage());
      await settingsTab.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await settingsTab.waitForFunction(function () { return document.getElementById('input-name').value !== ''; });
      // Only the upper handle is moved: lowered to 18 it pushes the lower one
      // down with it, and raised to 100 it leaves the lower one at 18. The
      // answer is the range as stored once the save says so.
      const saveAgeMax = async function (max) {
        await settingsTab.evaluate(function () { document.getElementById('discovery-status').textContent = ''; });
        await settingsTab.locator('#age-max').fill(String(max));
        await settingsTab.click('#save-discovery');
        await becomes(settingsTab, function () {
          return /^Saved/.test(document.getElementById('discovery-status').textContent.trim());
        });
        return settingsTab.evaluate(async function () {
          const prefs = (await window.ZC.store.getUser(window.ZC.auth.current.uid)).preferences;
          return prefs.ageMin + '-' + prefs.ageMax;
        });
      };
      // A load has finished once the live region says how it went and the
      // stack holds cards or an empty state that the load drew: an empty
      // state marked `data-e2e-old` is the one on screen before the press.
      const settled = function () {
        return becomes(deckTab, function () {
          const stack = document.getElementById('deck-stack');
          const said = document.getElementById('deck-status').textContent;
          return !!said && said !== 'Loading your deck…' && !stack.querySelector('[data-e2e-old]') &&
            !!(stack.querySelector('.swipe-card:not([data-exiting])') || stack.querySelector('.empty h3'));
        });
      };
      // The cards, the empty state's heading, and how many profiles the live
      // region says were ranked.
      const dealt = function () {
        return deckTab.evaluate(function () {
          const stack = document.getElementById('deck-stack');
          const heading = stack.querySelector('.empty h3');
          const said = document.getElementById('deck-status').textContent.trim();
          const ranked = /^(\d+) profiles ranked/.exec(said);
          return {
            cards: stack.querySelectorAll('.swipe-card:not([data-exiting])').length,
            empty: heading ? heading.textContent.trim() : null,
            ranked: ranked ? Number(ranked[1]) : 0,
            said: said
          };
        });
      };
      // Press the button of the empty or error state on screen, marked
      // `data-e2e-old` first so that `settled` waits for the state the press
      // draws. Answered rather than thrown, for the reason `reached` gives.
      const press = async function (label) {
        await deckTab.bringToFront();
        await deckTab.evaluate(function () {
          const empty = document.querySelector('#deck-stack .empty');
          if (empty) empty.setAttribute('data-e2e-old', '');
        });
        return deckTab.locator('#deck-stack .empty button', { hasText: label })
          .click({ timeout: 5000 }).then(function () { return true; }, function () { return false; });
      };
      // What a reload of the deck tab deals, once it has settled.
      const afterReload = async function () {
        await deckTab.reload({ waitUntil: 'domcontentloaded' });
        await settled();
        return dealt();
      };
      const errorsSaid = function () {
        return widened.errors.length ? '; ' + widened.errors.slice(0, 3).join(' | ') : '';
      };
      const narrowedTo = await saveAgeMax(18);
      const narrowed = await afterReload();
      const widenedTo = await saveAgeMax(100);
      const pressed = await press('Check again');
      const loadedAgain = pressed && await settled();
      const checked = await dealt();
      const reloaded = await afterReload();
      // The deck going empty under 18 is what makes this a test: a deck that
      // still had cards would pass whatever "Check again" ranked with.
      t.check('"Check again" deals what a reload does once the filters the deck went empty under are widened in another tab',
        narrowedTo === '18-18' && narrowed.cards === 0 && narrowed.empty !== null && widenedTo === '18-100' &&
          loadedAgain && checked.cards > 0 && checked.ranked === reloaded.ranked && widened.errors.length === 0,
        (narrowed.cards === 0 && narrowed.empty !== null ? '' : 'the deck did not go empty under ' + narrowedTo +
          ', so this tested nothing — ') +
          'after "Check again" ' + checked.cards + ' card(s), "' + checked.said + '"; after a reload "' + reloaded.said +
          '"; stored ' + narrowedTo + ', then ' + widenedTo + (pressed ? '' : '; there was no "Check again" to press') +
          errorsSaid());

      // The same press, failing. With no connection, "Check again" fails at
      // its re-read, which takes no copy and says so only in a warning, and
      // again at listCandidates' own read of users/{uid}. The error's Retry
      // called `load()` alone, so it ranked with the copy the page had loaded
      // with: against the emulators, with the range widened and the press
      // made offline, the Retry once the connection was back said nobody
      // fits where a reload dealt three cards. Here the store's getUser and
      // listCandidates reject once each: the two reads that fail with no
      // connection.
      const narrowedAgainTo = await saveAgeMax(18);
      const narrowedAgain = await afterReload();
      const widenedAgainTo = await saveAgeMax(100);
      await deckTab.evaluate(function () {
        const store = window.ZC.store;
        ['getUser', 'listCandidates'].forEach(function (name) {
          const real = store[name];
          store[name] = function () {
            store[name] = real;
            return Promise.reject(new Error('e2e: no connection for ' + name));
          };
        });
      });
      widened.expectConsoleError(/The deck failed to load/);
      const pressedToFail = await press('Check again');
      const failedShown = pressedToFail && await settled();
      const failed = await dealt();
      // Still the range the page loaded with, or the re-read did not fail and
      // the Retry below would test nothing.
      const heldAfterFailure = await deckTab.evaluate(function () {
        const prefs = (window.ZC.auth.doc && window.ZC.auth.doc.preferences) || {};
        return prefs.ageMin + '-' + prefs.ageMax;
      });
      const retried = failedShown && await press('Retry');
      const retryLoaded = retried && await settled();
      widened.expectConsoleError(null);
      const afterRetry = await dealt();
      const reloadedAfterRetry = await afterReload();
      t.check('and so does its Retry after a "Check again" whose re-read failed with it, as both reads do with no connection',
        narrowedAgainTo === '18-18' && narrowedAgain.cards === 0 && widenedAgainTo === '18-100' &&
          failed.empty === 'Your deck could not load' && heldAfterFailure === '18-18' && retryLoaded &&
          afterRetry.cards > 0 && afterRetry.ranked === reloadedAfterRetry.ranked && widened.errors.length === 0,
        (narrowedAgain.cards === 0 ? '' : 'the deck did not go empty under ' + narrowedAgainTo + ', so this tested nothing — ') +
          (heldAfterFailure === '18-18' ? '' : 'the re-read did not fail, so this tested nothing — ') +
          '"Check again" drew ' + JSON.stringify(failed.empty) + ' with ' + heldAfterFailure + ' held; after Retry ' +
          afterRetry.cards + ' card(s), "' + afterRetry.said + '"; after a reload "' + reloadedAfterRetry.said + '"' +
          (retried ? '' : '; there was no Retry to press') + errorsSaid());

      // The engine's filters are mutual, so they read the account's own age,
      // gender and place, in its profile, as well as its preferences, and the
      // deck took up only the preferences. With the birthdate saved as
      // 1927-01-15 in a profile tab (age 99, past every seed candidate's own
      // range), the deck reloaded empty, and the birthdate put back, "Check
      // again" went on saying nobody fits: the engine was still handed 99.
      // The year here moves with the calendar, so the age stays that far out.
      const profileTab = widened.watch(await widened.context.newPage());
      await profileTab.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
      await profileTab.waitForSelector('#profile-main:not(.hidden)');
      const birthdate = await profileTab.inputValue('#input-birthdate');
      // The answer is the age as stored once the save says so.
      const saveBirthdate = async function (date) {
        await profileTab.bringToFront();
        await profileTab.fill('#input-birthdate', date);
        await profileTab.evaluate(function () { document.getElementById('save-status').textContent = ''; });
        await profileTab.click('#save-btn');
        await becomes(profileTab, function () {
          return !document.getElementById('save-btn').hasAttribute('aria-busy') &&
            /^Saved/.test(document.getElementById('save-status').textContent.trim());
        });
        return profileTab.evaluate(async function () {
          return (await window.ZC.store.getUser(window.ZC.auth.current.uid)).profile.age;
        });
      };
      const bornAt = await profileTab.evaluate(async function () {
        return (await window.ZC.store.getUser(window.ZC.auth.current.uid)).profile.age;
      });
      const agedTo = await saveBirthdate((new Date().getFullYear() - 99) + '-01-15');
      const aged = await afterReload();
      const correctedTo = await saveBirthdate(birthdate);
      const pressedAged = await press('Check again');
      const agedLoaded = pressedAged && await settled();
      const checkedAged = await dealt();
      const reloadedAged = await afterReload();
      t.check('"Check again" deals what a reload does once a birthdate the deck went empty under is corrected in another tab',
        !!birthdate && aged.cards === 0 && aged.empty !== null && correctedTo === bornAt && agedLoaded &&
          checkedAged.cards > 0 && checkedAged.ranked === reloadedAged.ranked && widened.errors.length === 0,
        (aged.cards === 0 && aged.empty !== null ? '' : 'the deck did not go empty at age ' + agedTo +
          ', so this tested nothing — ') +
          'after "Check again" ' + checkedAged.cards + ' card(s), "' + checkedAged.said + '"; after a reload "' +
          reloadedAged.said + '"; stored age ' + bornAt + ', then ' + agedTo + ', then ' + correctedTo +
          (pressedAged ? '' : '; there was no "Check again" to press') + errorsSaid());

      // The block list is the last thing a load ranks with that the deck takes
      // up (the learning stays its own), and a demo reset, which rebuilds the
      // account from the seed, empties it again. With Maya
      // on it (what "Block and unmatch" writes, written here through the
      // store), the range narrowed until the deck reloaded empty, and the
      // demo data reset in Settings, "Check again" ranked 14 with Theo on top
      // where a reload ranked 15 with Maya on top: the store handed Maya over
      // and the engine dropped her on the list the page had loaded with.
      const blockedBefore = await deckTab.evaluate(async function () {
        const uid = window.ZC.auth.current.uid;
        await window.ZC.store.updateUser(uid, { blocked: ['maya-okonkwo'] });
        return (await window.ZC.store.getUser(uid)).blocked.join();
      });
      const narrowedToBlock = await saveAgeMax(18);
      const blockedEmpty = await afterReload();
      await settingsTab.bringToFront();
      await settingsTab.click('#reset-demo');
      const resetAsked = await settingsTab.locator('.modal[role="dialog"] button', { hasText: 'Reset it' })
        .click({ timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const resetDone = resetAsked && await becomes(settingsTab, function () {
        return Array.prototype.some.call(document.querySelectorAll('.toast'), function (node) {
          return /Demo data reset/.test(node.textContent);
        });
      });
      const pressedReset = await press('Check again');
      const resetLoaded = pressedReset && await settled();
      const checkedReset = Object.assign(await dealt(), { top: (await topCard(deckTab)).uid });
      const reloadedReset = Object.assign(await afterReload(), { top: (await topCard(deckTab)).uid });
      // Maya on top of the reload is what makes this a test: a reset deck
      // without her would pass whatever block list "Check again" ranked with.
      t.check('and so does "Check again" after a demo reset in another tab empties the block list it loaded with',
        blockedBefore === 'maya-okonkwo' && narrowedToBlock === '18-18' && blockedEmpty.cards === 0 && resetDone &&
          resetLoaded && reloadedReset.top === 'maya-okonkwo' && checkedReset.cards > 0 &&
          checkedReset.ranked === reloadedReset.ranked && checkedReset.top === reloadedReset.top &&
          widened.errors.length === 0,
        (reloadedReset.top === 'maya-okonkwo' ? '' : 'Maya was not on top of a reload after the reset, so this tested nothing — ') +
          'blocked ' + JSON.stringify(blockedBefore) + ', ' + (blockedEmpty.cards === 0 ? 'empty' : 'not empty') +
          ' under ' + narrowedToBlock + ', reset ' + (resetDone ? 'done' : 'not done') + '; after "Check again" "' +
          checkedReset.said + '" (' + (checkedReset.top || 'no card') + ' on top); after a reload "' + reloadedReset.said +
          '"' + (pressedReset ? '' : '; there was no "Check again" to press') + errorsSaid());
    } finally {
      await widened.context.close();
    }

    /* ---- the shortcuts modal ---- */
    await page.click('#btn-shortcuts');
    await page.waitForSelector('.modal[role="dialog"]');
    const opened = await page.evaluate(function () {
      const dialog = document.querySelector('.modal[role="dialog"]');
      const title = dialog.querySelector('.modal-title');
      return {
        modal: dialog.getAttribute('aria-modal') === 'true',
        labelled: !!(title && title.id && dialog.getAttribute('aria-labelledby') === title.id),
        focusInside: dialog.contains(document.activeElement)
      };
    });
    t.check('the shortcuts modal is a labelled dialog', opened.modal && opened.labelled, JSON.stringify(opened));
    t.check('focus moves into the shortcuts modal', opened.focusInside);
    const shortcutsTitle = (await page.textContent('.modal[role="dialog"] .modal-title')).trim();

    await page.keyboard.press('Escape');
    const closed = await reached(page, '.modal[role="dialog"]', 'detached');
    const focusAfter = await page.evaluate(function () {
      return document.activeElement ? document.activeElement.id : null;
    });
    const escaped = t.check('Escape closes the shortcuts modal', closed, closed ? '' : 'still open after Escape');
    t.check('Escape returns focus to the opener', focusAfter === 'btn-shortcuts', 'activeElement=#' + focusAfter);
    // With the dialog still up, the one below would be found before "?" did anything.
    if (!escaped) return;

    // The "?" key is the documented way in, and it is a separate code path.
    // Told apart by its title, because any dialog at all satisfied the wait
    // this check used to follow.
    await page.keyboard.press('Shift+Slash');
    const asked = await reached(page, '.modal[role="dialog"]', 'visible');
    const askedTitle = asked ? (await page.textContent('.modal[role="dialog"] .modal-title')).trim() : '';
    t.check('"?" opens the shortcuts modal', asked && askedTitle === shortcutsTitle,
      asked ? 'title=' + askedTitle : 'no dialog opened');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal[role="dialog"]', { state: 'detached' });

    /* ---- a press on a card decided somewhere else leaves nothing to rewind ---- */

    // What the store answers as decided already recorded nothing, so the deck
    // keeps no history entry for it. It kept one, and a rewind of it deleted
    // the decision on record: after an unmatch, which leaves a pass where the
    // like was (data-store.js unmatch), that put the person back in the deck
    // the unmatch had promised to keep them out of. Loaded afresh, so that
    // the history starts empty and the Rewind button says what it holds; the
    // Retry section below loads its own pages.
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const stale = await topCard(page);
    const rewindAtFirst = await page.evaluate(function () { return document.getElementById('btn-rewind').disabled; });
    await page.evaluate(function (args) {
      return window.ZC.store.recordSwipe(args.me, args.uid, 'pass');
    }, { me: me, uid: stale.uid });
    await page.keyboard.press('ArrowRight');
    const staleTold = await page.waitForFunction(function () {
      const toasts = Array.prototype.map.call(document.querySelectorAll('.toast'), function (node) {
        return (node.textContent || '').trim();
      }).filter(function (text) { return /already/i.test(text); });
      return toasts.length ? toasts[toasts.length - 1] : null;
    }, null, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); }, function () { return null; });
    // The toast is said after the history has been put right, in one task.
    const staleAfter = await page.evaluate(function (args) {
      return window.ZC.store.getSwipes(args.me).then(function (list) {
        return {
          rewindDisabled: document.getElementById('btn-rewind').disabled,
          stored: list.filter(function (swipe) { return swipe.to === args.uid; }).map(function (swipe) { return swipe.action; })
        };
      });
    }, { me: me, uid: stale.uid });
    t.check('and that press leaves nothing to rewind, so the decision on record cannot be undone from this page',
      rewindAtFirst === true && !!staleTold && staleAfter.rewindDisabled === true && staleAfter.stored.join() === 'pass',
      stale.name + ': rewind ' + (rewindAtFirst ? 'off' : 'on') + ' -> ' + (staleAfter.rewindDisabled ? 'off' : 'on') +
        ', toast ' + JSON.stringify(staleTold) + ', stored ' + JSON.stringify(staleAfter.stored));
    await h.closeBurst(page);

    /* ---- Retry, when the deck could not start ---- */

    // requireProfile rejects when the profile could not be read while the
    // browser is online and no read is out to wait for (auth.js): Firestore
    // out of reach, or the day's free reads spent. The deck shows its error
    // then, and its Retry called `load()`, which ranks against the profile the
    // guard never gave it: a TypeError on every click, and the error for good.
    // The guard is made to fail on the first load only, counted in
    // sessionStorage so the load the Retry asks for gets through, and only on
    // a load whose URL asks for it, so nothing else in this spec meets it.
    // `missing` takes the guard away instead, one of the things the page's
    // boot reads as scripts that did not all load: the same error, the same
    // Retry, and no profile behind it either.
    await page.addInitScript(function () {
      const fault = new URLSearchParams(window.location.search).get('zcguard');
      if (fault !== 'reject' && fault !== 'missing') return;
      const store = window.sessionStorage;
      store.setItem('zc.e2e.guardLoads', String((Number(store.getItem('zc.e2e.guardLoads')) || 0) + 1));
      const left = Number(store.getItem('zc.e2e.guardFaults')) || 0;
      if (left < 1) return;
      store.setItem('zc.e2e.guardFaults', String(left - 1));
      // Once auth.js, the last shared script before app.js, has run: ZC.store,
      // ZC.matching and ZC.auth exist, and neither app.js nor the page's own
      // script has started anything. A script's load event comes straight after
      // it runs, as a tag in the HTML or added by loader.js. DOMContentLoaded no
      // longer waits for the page's scripts (docs/ARCHITECTURE.md §2).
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
     * Load the deck with one fault, press what its error offers, and report.
     * @param {string} fault 'reject' or 'missing'
     * @returns {Promise<{failed:boolean, label:string, restarted:boolean, loads:number}>}
     */
    const retryAfter = async function (fault) {
      await page.evaluate(function () {
        window.sessionStorage.setItem('zc.e2e.guardFaults', '1');
        window.sessionStorage.setItem('zc.e2e.guardLoads', '0');
      });
      await page.goto(ctx.base + '/dashboard.html?zcguard=' + fault, { waitUntil: 'domcontentloaded' });
      const failed = await reached(page, '#deck-stack .empty button', 'visible');
      const label = failed ? (await page.textContent('#deck-stack .empty button')).trim() : '';
      if (failed) await page.click('#deck-stack .empty button');
      const restarted = failed && await reached(page, '#deck-stack .swipe-card', 'visible');
      const loads = await page.evaluate(function () {
        return Number(window.sessionStorage.getItem('zc.e2e.guardLoads')) || 0;
      });
      return { failed: failed, label: label, restarted: restarted, loads: loads };
    };
    const retryDetail = function (run) {
      return (run.failed ? 'the error offered ' + JSON.stringify(run.label) : 'the error never showed') +
        '; ' + run.loads + ' load(s) of the page; ' + (run.restarted ? 'the deck came up' : 'no card after the click');
    };
    ctx.session.expectConsoleError(/The dashboard could not start/);
    const guardRun = await retryAfter('reject');
    ctx.session.expectConsoleError(null);
    t.check('Retry on a deck that could not start starts the page again, guard and all, and the deck comes up',
      guardRun.failed && guardRun.label === 'Retry' && guardRun.restarted && guardRun.loads === 2,
      retryDetail(guardRun));
    // Nothing is expected in the console this time: this path logs nothing.
    const scriptsRun = await retryAfter('missing');
    t.check('and so does Retry on a deck whose scripts did not all load',
      scriptsRun.failed && scriptsRun.label === 'Retry' && scriptsRun.restarted && scriptsRun.loads === 2,
      retryDetail(scriptsRun));

    /* ---- left open across midnight ---- */

    // Last, because it moves the clock, and the clock stays moved for the rest
    // of this browser context. The free super like spent and likes left is the
    // ordinary evening, and the one the deck used to get wrong: a swipe re-reads
    // the budgets, but the only thing that re-read them because the day had
    // turned was the limit banner's countdown, which runs only while the LIKES
    // are used up. So a deck nobody touched went on giving yesterday's numbers,
    // with the Super button disabled, into the new day until the next swipe.
    const now = new Date();
    await page.clock.install({ time: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 58, 0) });
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const spendToday = function () {
      return page.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
          usage: { date: window.ZC.util.todayKey(), likes: 3, superLikes: 1, rewinds: 0 }
        });
      });
    };
    const superSpent = function () {
      return becomes(page, function () {
        const button = document.getElementById('btn-super');
        return /\b0 super likes left/.test(document.getElementById('usage-hint').textContent || '') &&
          !!button && button.disabled;
      });
    };
    const superBack = function () {
      return becomes(page, function () {
        const button = document.getElementById('btn-super');
        const text = document.getElementById('usage-hint').textContent || '';
        const likes = /^(\d+) of (\d+) likes left today/.exec(text);
        return !!likes && likes[1] === likes[2] && /\b1 super like left/.test(text) && !!button && !button.disabled;
      });
    };
    await spendToday();
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const evening = await superSpent();
    const beforeMidnight = await budgetShown(page);
    // Three minutes on: past midnight, with every timer the page set run on the
    // way, which is what an open tab gets.
    await page.clock.runFor(3 * 60 * 1000);
    const morning = evening && await superBack();
    const afterMidnight = await budgetShown(page);
    t.check('left open across midnight, the deck re-reads its budgets: the new day\'s likes, its super like and the Super button',
      evening && morning,
      JSON.stringify(beforeMidnight) + ' -> ' + JSON.stringify(afterMidnight));

    // A machine asleep across midnight runs no timers while it sleeps, and a
    // timer that was due during the sleep is not something to count on
    // afterwards. `setSystemTime` is that case: it moves `Date` a day on and
    // leaves every timer the page set exactly where it was. What the person
    // does next is come back to the tab.
    await spendToday();
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const asleep = await superSpent();
    const beforeSleep = await budgetShown(page);
    const nextDay = await page.evaluate(function () { return Date.now() + 24 * 60 * 60 * 1000; });
    await page.clock.setSystemTime(nextDay);
    await page.evaluate(function () { document.dispatchEvent(new Event('visibilitychange')); });
    const awake = asleep && await superBack();
    const afterSleep = await budgetShown(page);
    t.check('and a tab come back to on a later day re-reads them too, with no timer having run',
      asleep && awake,
      JSON.stringify(beforeSleep) + ' -> ' + JSON.stringify(afterSleep) + ' on ' + new Date(nextDay).toDateString());

    // A page the browser kept whole in its back/forward cache comes back with
    // `pageshow` rather than a load. The event is dispatched by hand, as
    // `visibilitychange` is above: what is checked is that the deck listens
    // for it, with the day moved on the same way.
    await spendToday();
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const kept = await superSpent();
    const beforeKept = await budgetShown(page);
    const dayAfter = await page.evaluate(function () { return Date.now() + 24 * 60 * 60 * 1000; });
    await page.clock.setSystemTime(dayAfter);
    await page.evaluate(function () {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    const shownAgain = kept && await superBack();
    const afterKept = await budgetShown(page);
    t.check('and so does a page given back by the back/forward cache on a later day',
      kept && shownAgain,
      JSON.stringify(beforeKept) + ' -> ' + JSON.stringify(afterKept) + ' on ' + new Date(dayAfter).toDateString());

    // The other way across midnight. The clock stands a minute or so after
    // midnight now; the day is spent there, and the clock is put back two
    // hours, as NTP puts right one that ran fast, or as a flight west moves the
    // zone. Round 31 measured the demo deck giving the whole day back after
    // that, and again at the real midnight: the counter took its own record,
    // dated the day after the clock's, for yesterday's and zeroed it.
    const spentAt = await page.evaluate(async function () {
      const uid = window.ZC.auth.current.uid;
      const limit = (await window.ZC.store.canSpend(uid, 'likes')).limit;
      await window.ZC.store.updateUser(uid, {
        usage: { date: window.ZC.util.todayKey(), likes: limit, superLikes: 1, rewinds: 0 }
      });
      return { day: window.ZC.util.todayKey(), limit: limit };
    });
    const twoHoursBack = await page.evaluate(function () { return Date.now() - 2 * 60 * 60 * 1000; });
    await page.clock.setSystemTime(twoHoursBack);
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const stillSpent = await becomes(page, function () {
      return /^0 of \d+ likes left today/.test((document.getElementById('usage-hint').textContent || '').trim());
    });
    // Each read below also measures, by the page's clock, how long is left
    // until the local midnight that ends the day the likes were spent on.
    const deckBack = await page.evaluate(async function (spentDay) {
      const start = window.ZC.util.toDate(spentDay);
      const ends = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
      const banner = document.getElementById('limit-banner');
      return {
        day: window.ZC.util.todayKey(),
        hint: (document.getElementById('usage-hint').textContent || '').trim(),
        likeDisabled: document.getElementById('btn-like').disabled,
        banner: banner && !banner.classList.contains('hidden')
          ? (document.getElementById('limit-text').textContent || '').trim() : null,
        region: (document.getElementById('limit-status').textContent || '').trim(),
        toEnd: ends - Date.now(),
        stored: (await window.ZC.store.getUser(window.ZC.auth.current.uid)).usage
      };
    }, spentAt.day);
    await page.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#usage-list[aria-busy="false"] .usage-row');
    const meter = await page.evaluate(function () {
      return Array.prototype.map.call(document.querySelectorAll('#usage-list .usage-row'), function (row) {
        return row.textContent.replace(/\s+/g, ' ').trim();
      });
    });
    const resetLine = await page.evaluate(function (spentDay) {
      const start = window.ZC.util.toDate(spentDay);
      const ends = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
      return { text: (document.getElementById('usage-reset').textContent || '').trim(), toEnd: ends - Date.now() };
    }, spentAt.day);
    const usedAll = new RegExp('^Likes ?' + spentAt.limit + ' of ' + spentAt.limit + ' used');
    t.check('and a clock put back across midnight, with that day spent, finds it spent: the deck\'s hint and Like button, and the plans page meter',
      stillSpent && deckBack.likeDisabled && deckBack.day < spentAt.day && deckBack.stored.date === spentAt.day &&
        deckBack.stored.likes === spentAt.limit && usedAll.test(meter[0] || ''),
      'spent on ' + spentAt.day + ', put back to ' + deckBack.day + ': ' + JSON.stringify(deckBack.hint) +
        (deckBack.likeDisabled ? ', Like disabled' : ', Like enabled') + ', stored ' + JSON.stringify(deckBack.stored) +
        '; plans ' + JSON.stringify(meter));

    // And both say when the likes come back, which is when the day they were
    // spent on ends: the device rolls over only once its own day is later than
    // the record's. Round 31 measured the two counting to the midnight the
    // clock now comes to first instead: at 22:31 the deck's banner said "They
    // come back in 1h 28m" and the plans page "in about 1 hour", and three
    // minutes past that midnight the likes were still spent and the banner
    // said "23h 56m".
    const countdown = /They come back in (\d+)h (\d+)m, at midnight\./.exec(deckBack.banner || '');
    const bannerMinutes = countdown ? Number(countdown[1]) * 60 + Number(countdown[2]) : NaN;
    t.check('and the deck\'s limit banner counts down to the end of the day the likes were spent on, not to the midnight the clock comes to first',
      stillSpent && Math.abs(bannerMinutes - deckBack.toEnd / 60000) <= 2,
      JSON.stringify(deckBack.banner) + ' on ' + deckBack.day + ', ' + Math.round(deckBack.toEnd / 60000) +
        ' minutes before ' + spentAt.day + ' ends');
    const resetHours = /, in about (\d+) hours?\./.exec(resetLine.text);
    t.check('and so does the plans page\'s line saying when the counters reset',
      !!resetHours && Math.abs(Number(resetHours[1]) - resetLine.toEnd / 3600000) < 0.6,
      JSON.stringify(resetLine.text) + ', ' + (resetLine.toEnd / 3600000).toFixed(2) + ' hours before ' + spentAt.day + ' ends');

    // The banner a press raises is painted from the read the press makes
    // before it spends, not from the deck's last full read, and that read is
    // the first to know when another device of the account has rolled the
    // record over to its later day since. Round 31's review loaded a deck on
    // its own day with likes left, had the other device spend the next day,
    // and pressed Like: refused, the banner said "They come back in 1h 59m"
    // with 1,560 minutes left of that next day. With one like left there, the
    // like went through and said the same until its write landed and the
    // budgets were read again. Here the record is written as the other device
    // leaves it, after the deck has loaded, and the deck is told nothing, as
    // it is told nothing of another device's swipes.
    const loadBehind = async function (likesThere) {
      await page.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
          usage: { date: window.ZC.util.todayKey(), likes: 3, superLikes: 0, rewinds: 0 }
        });
      });
      await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#deck-stack .swipe-card');
      const loaded = await becomes(page, function (limit) {
        return new RegExp('^' + (limit - 3) + ' of ' + limit + ' likes left today')
          .test((document.getElementById('usage-hint').textContent || '').trim());
      }, spentAt.limit);
      await page.evaluate(function (args) {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
          usage: { date: args.day, likes: args.likes, superLikes: 1, rewinds: 0 }
        });
      }, { day: spentAt.day, likes: likesThere });
      return loaded;
    };
    const bannerUp = function (whileHeld) {
      return becomes(page, function (held) {
        const banner = document.getElementById('limit-banner');
        return !!banner && !banner.classList.contains('hidden') && (!held || !!(window.__zcHeld && window.__zcHeld.go));
      }, whileHeld);
    };
    const pressedBanner = function () {
      return page.evaluate(function (spentDay) {
        const start = window.ZC.util.toDate(spentDay);
        const ends = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
        const banner = document.getElementById('limit-banner');
        const top = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
        return {
          day: window.ZC.util.todayKey(),
          banner: banner && !banner.classList.contains('hidden')
            ? (document.getElementById('limit-text').textContent || '').trim() : null,
          toEnd: ends - Date.now(),
          top: (top && top.dataset.uid) || ''
        };
      }, spentAt.day);
    };
    const minutesShown = function (text) {
      const shown = /They come back in (\d+)h (\d+)m, at midnight\./.exec(text || '');
      return shown ? Number(shown[1]) * 60 + Number(shown[2]) : NaN;
    };
    const pressedDetail = function (read) {
      return JSON.stringify(read.banner) + ' on ' + read.day + ', ' + Math.round(read.toEnd / 60000) +
        ' minutes before ' + spentAt.day + ' ends';
    };

    const refuseLoaded = await loadBehind(spentAt.limit);
    const refusedCard = await topCard(page);
    // Each toast is kept as it is shown, as it is gone in a few seconds.
    await page.evaluate(function () {
      const shown = [];
      window.__zcToasts = shown;
      new MutationObserver(function (records) {
        records.forEach(function (record) {
          Array.prototype.forEach.call(record.addedNodes, function (node) {
            if (!node.classList) return;
            const toasts = node.classList.contains('toast') ? [node] : node.querySelectorAll('.toast');
            Array.prototype.forEach.call(toasts, function (one) { shown.push((one.textContent || '').trim()); });
          });
        });
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.click('#btn-like');
    const refusedUp = await bannerUp(false);
    const refused = await pressedBanner();
    t.check('and a like refused on a deck loaded with likes left, once another device of the account has spent the next day, raises a banner that counts down to that day\'s end',
      refuseLoaded && refusedUp && refused.top === refusedCard.uid &&
        Math.abs(minutesShown(refused.banner) - refused.toEnd / 60000) <= 2,
      (refuseLoaded ? '' : 'the deck never showed the likes left; ') +
        (refused.top === refusedCard.uid ? '' : 'the like went through; ') + pressedDetail(refused));

    // What the deck says, as well as what it shows. The countdown is not read
    // out (see updateLimitBanner), so the banner's own region, the deck's and
    // the toasts are all a screen reader has, and each said "at midnight",
    // the nearer one: over a countdown of 25h 59m, the region "They come back
    // at midnight." and the refused like's toast "They reset at midnight". The
    // super like spent on the next day is pressed too, refused in its turn,
    // as the deck still counts the one it loaded with.
    const spoken = await page.evaluate(function () {
      return {
        region: (document.getElementById('limit-status').textContent || '').trim(),
        deck: (document.getElementById('deck-status').textContent || '').trim()
      };
    });
    // From the keyboard: the like's toast can sit over the Super button.
    await page.focus('#deck-stack .swipe-card');
    await page.keyboard.press('ArrowUp');
    const superRefused = await becomes(page, function () {
      return /^Super like unavailable/.test((document.getElementById('deck-status').textContent || '').trim());
    });
    spoken.toasts = await page.evaluate(function () { return window.__zcToasts.slice(); });
    // The later midnight is named by the day it ends, and every sentence is
    // held to that name where this check held it to "at the end of tomorrow",
    // the words it had until round 31's review found them still said on that
    // day, a day late (see the deck left open past its own midnight, below).
    // The name is worked out here from the date alone, not by the page: a
    // calendar date falls on the same weekday in every zone.
    const spentParts = spentAt.day.split('-').map(Number);
    const spentWeekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
      new Date(Date.UTC(spentParts[0], spentParts[1] - 1, spentParts[2])).getUTCDay()];
    const laterMidnight = new RegExp(' at midnight at the end of ' + spentWeekday + '\\b');
    t.check('and it names the midnight that ends the day the likes were spent on, not the midnight that comes first: in the banner\'s region, after a load or a refused like, in the deck\'s own, and in the toasts for the like and for a super like refused after it',
      refusedUp && superRefused && new RegExp('They come back at midnight at the end of ' + spentWeekday + '\\.$').test(deckBack.region) &&
        new RegExp('They come back at midnight at the end of ' + spentWeekday + '\\.$').test(spoken.region) &&
        new RegExp('It resets at midnight at the end of ' + spentWeekday + '\\.$').test(spoken.deck) &&
        spoken.toasts.some(function (text) { return /^You have used today's likes\./.test(text) && laterMidnight.test(text); }) &&
        spoken.toasts.some(function (text) { return /super like/.test(text) && laterMidnight.test(text); }),
      JSON.stringify({ day: spentAt.day + ', ' + spentWeekday, afterLoad: deckBack.region, region: spoken.region, deck: spoken.deck, toasts: spoken.toasts }) +
        (superRefused ? '' : '; the super like was never refused'));

    // The write is held so the banner read is the one the press painted.
    const lastLoaded = await loadBehind(spentAt.limit - 1);
    const lastCard = await topCard(page);
    await page.evaluate(function () {
      const store = window.ZC.store;
      const held = { recordSwipe: store.recordSwipe, go: null };
      window.__zcHeld = held;
      store.recordSwipe = function () {
        const args = arguments;
        return new Promise(function (resolve) { held.go = resolve; })
          .then(function () { return held.recordSwipe.apply(store, args); });
      };
    });
    await page.click('#btn-like');
    const lastUp = await bannerUp(true);
    const lastLike = await pressedBanner();
    await page.evaluate(function () {
      const held = window.__zcHeld;
      delete window.__zcHeld;
      window.ZC.store.recordSwipe = held.recordSwipe;
      if (held.go) held.go();
    });
    // And the like is let finish before the spec ends, which it does when
    // its bump lands on the next day's record.
    const lastLanded = await page.evaluate(function (args) {
      const deadline = Date.now() + 5000;
      function poll() {
        return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (doc) {
          const usage = (doc && doc.usage) || {};
          if (usage.date === args.day && usage.likes === args.limit) return true;
          if (Date.now() > deadline) return false;
          return new Promise(function (resolve) { window.setTimeout(resolve, 50); }).then(poll);
        });
      }
      return poll();
    }, { day: spentAt.day, limit: spentAt.limit });
    await h.closeBurst(page);
    t.check('and so does the next day\'s last like, which goes through, from the moment it is pressed',
      lastLoaded && lastUp && lastLike.top !== lastCard.uid && lastLanded &&
        Math.abs(minutesShown(lastLike.banner) - lastLike.toEnd / 60000) <= 2,
      (lastLoaded ? '' : 'the deck never showed the likes left; ') + (lastUp ? '' : 'no banner while the write was held; ') +
        (lastLanded ? '' : 'the like never landed on ' + spentAt.day + '; ') + pressedDetail(lastLike));

    // A banner already up is not raised again by a press under it, but the
    // read that press makes can find the record moved on to the next day,
    // spent there by another device of the account, and then the likes come
    // back a day later than the banner's region said. Round 31's review had
    // the deck's own day spent, the banner up and its region saying "They
    // come back at midnight.", then the next day spent elsewhere: Like,
    // pressed from the keyboard, was refused, the countdown went to 25h 59m
    // and the deck's own region named the later midnight, but the banner's
    // region kept "at midnight", the one that comes first. It kept it too,
    // over 25h 29m, when the clock went back two hours under a deck with
    // its own day spent (round 31's review, probe q3, S3); this is the
    // press.
    await page.evaluate(function (limit) {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
        usage: { date: window.ZC.util.todayKey(), likes: limit, superLikes: 0, rewinds: 0 }
      });
    }, spentAt.limit);
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const ownUp = await bannerUp(false);
    const ownSaid = await page.evaluate(function () {
      return (document.getElementById('limit-status').textContent || '').trim();
    });
    await page.evaluate(function (args) {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
        usage: { date: args.day, likes: args.limit, superLikes: 1, rewinds: 0 }
      });
    }, { day: spentAt.day, limit: spentAt.limit });
    await page.focus('#deck-stack .swipe-card');
    await page.keyboard.press('ArrowRight');
    const movedOn = await becomes(page, function () {
      return /^Like unavailable/.test((document.getElementById('deck-status').textContent || '').trim());
    });
    const resaid = await pressedBanner();
    resaid.region = await page.evaluate(function () {
      return (document.getElementById('limit-status').textContent || '').trim();
    });
    t.check('and a banner already up for the deck\'s own day, once a press under it finds the next day spent elsewhere, says again when they come back: its region names the midnight that ends that next day',
      ownUp && /They come back at midnight\.$/.test(ownSaid) && movedOn &&
        new RegExp('They come back at midnight at the end of ' + spentWeekday + '\\.$').test(resaid.region) &&
        Math.abs(minutesShown(resaid.banner) - resaid.toEnd / 60000) <= 2,
      (ownUp ? '' : 'no banner for the deck\'s own day; ') + (movedOn ? '' : 'Like was never refused; ') +
        JSON.stringify({ spent: spentAt.day + ', ' + spentWeekday, before: ownSaid, after: resaid.region }) + '; ' + pressedDetail(resaid));

    // Left open past its own midnight, a deck a day behind is on the day the
    // likes were spent on, and they come back at the next midnight. Its
    // banner stays up across that midnight, so the banner's region is not
    // raised again, though it is said again, as "at midnight", now that it
    // follows its sentence (the check before this one); and the deck's own
    // region keeps what its last refusal said. Round 31's review left decks
    // a day behind open from 22:00 to 00:00:31, every timer run: under a
    // banner counting 23h 59m, with 1,439 minutes left of that day, the
    // banner's region still said the likes came back "at midnight at the end
    // of tomorrow", and where Like had been refused at 22:00, so did the
    // deck's own region, a day late. Here the deck is loaded once more with
    // that day spent, and Like is pressed from the keyboard, as the button
    // is disabled. The two hours up to ten seconds before midnight are
    // jumped, as a tab woken from sleep jumps them: `fastForward` runs each
    // timer that falls due in them once, at their end. Run whole, they are
    // 7,200 ticks of the countdown, and they took 52 s per viewport. The
    // last ten seconds and the 31 after midnight are run with every timer,
    // the deck's own wake-up at midnight among them.
    await page.evaluate(function (args) {
      return window.ZC.store.updateUser(window.ZC.auth.current.uid, {
        usage: { date: args.day, likes: args.limit, superLikes: 1, rewinds: 0 }
      });
    }, { day: spentAt.day, limit: spentAt.limit });
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const nightUp = await bannerUp(false);
    await page.focus('#deck-stack .swipe-card');
    await page.keyboard.press('ArrowRight');
    const nightRefused = await becomes(page, function () {
      return /^Like unavailable/.test((document.getElementById('deck-status').textContent || '').trim());
    });
    const saidAt = function (spentDay) {
      return page.evaluate(function (day) {
        const start = window.ZC.util.toDate(day);
        const ends = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
        const banner = document.getElementById('limit-banner');
        return {
          day: window.ZC.util.todayKey(),
          banner: banner && !banner.classList.contains('hidden')
            ? (document.getElementById('limit-text').textContent || '').trim() : null,
          region: (document.getElementById('limit-status').textContent || '').trim(),
          deck: (document.getElementById('deck-status').textContent || '').trim(),
          toEnd: ends - Date.now()
        };
      }, spentDay);
    };
    const nightBefore = await saidAt(spentAt.day);
    const toMidnight = await page.evaluate(function () {
      const now = new Date();
      return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
    });
    await page.clock.fastForward(Math.max(0, toMidnight - 10000));
    await page.clock.runFor(10000 + 31000);
    const overnight = await saidAt(spentAt.day);
    t.check('and left open past its own midnight, onto the day they were spent on, it still names the midnight that ends that day: in its banner, in the banner\'s region, and in its own region after a refused like',
      nightUp && nightRefused && overnight.day === spentAt.day &&
        new RegExp('They come back at midnight( at the end of ' + spentWeekday + ')?\\.$').test(overnight.region) &&
        new RegExp('It resets at midnight( at the end of ' + spentWeekday + ')?\\.$').test(overnight.deck) &&
        Math.abs(minutesShown(overnight.banner) - overnight.toEnd / 60000) <= 2,
      (nightUp ? '' : 'no banner after the load; ') + (nightRefused ? '' : 'Like was never refused; ') +
        JSON.stringify({ spent: spentAt.day + ', ' + spentWeekday, before: nightBefore, after: overnight }));
  }
};
