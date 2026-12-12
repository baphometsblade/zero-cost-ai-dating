/* Swiping right onto one of the seeded inbound likers must produce the match
   overlay, and its openers must be usable rather than decorative. The overlay
   goes up when the like's write answers, not when the like is made, so it is
   also made to arrive at two moments that gap leaves room for: in the middle
   of the next card's drag, and while the keyboard-shortcuts dialog is open. */
'use strict';

// The demo seed gives you nine inbound likes among thirty-two profiles, so a
// match arrives within a few right swipes — but which swipe depends on the
// ranking, hence the bounded loop rather than a fixed count.
const MAX_SWIPES = 14;

/** The uid on the deck's top card, or null when there is none. */
function topUid(page) {
  return page.evaluate(function () {
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    return card ? card.dataset.uid || null : null;
  });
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
    const uid = await topUid(page);
    if (!uid || likers.indexOf(uid) !== -1) return uid;
    await h.pressDeckKey(page, 'ArrowLeft', await h.topCardName(page));
  }
  return null;
}

/**
 * Hold every swipe write until the spec opens the gate, the way the network
 * holds it in firebase mode: against the emulators with a 150 ms round trip,
 * the overlay for a like went up 0.9 to 1.1 seconds after the next card had
 * come up, measured twice, which is time enough to be dragging that card.
 * A gate rather than a delay, so that what happens before the answer and what
 * happens after it are decided by the spec and not by a race.
 * `window.__zcSwipeAnswered` turns true once a held write has answered; the
 * deck's own handling of that answer runs in the same task, so it is done by
 * the time anything outside the page can see the flag.
 * @param {Object} page a Playwright Page
 * @returns {Promise<void>}
 */
function holdSwipeWrites(page) {
  return page.evaluate(function () {
    const store = window.ZC.store;
    const real = window.__zcRealRecordSwipe || store.recordSwipe;
    let open = null;
    const gate = new Promise(function (resolve) { open = resolve; });
    window.__zcRealRecordSwipe = real;
    window.__zcOpenSwipeGate = open;
    window.__zcSwipeAnswered = false;
    store.recordSwipe = function () {
      const args = arguments;
      return gate.then(function () { return real.apply(store, args); }).then(function (out) {
        window.__zcSwipeAnswered = true;
        return out;
      });
    };
  });
}

/** Put the real swipe write back. */
function releaseSwipeWrites(page) {
  return page.evaluate(function () {
    if (window.__zcOpenSwipeGate) window.__zcOpenSwipeGate();
    if (window.__zcRealRecordSwipe) window.ZC.store.recordSwipe = window.__zcRealRecordSwipe;
    delete window.__zcRealRecordSwipe;
    delete window.__zcOpenSwipeGate;
  });
}

module.exports = {
  title: 'Match burst and icebreakers',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    let swipes = 0;
    let matched = false;
    while (swipes < MAX_SWIPES && !matched) {
      const before = await h.topCardName(page);
      if (!before) break;
      const after = await h.pressDeckKey(page, 'ArrowRight', before);
      swipes += 1;
      matched = after.burst;
    }
    if (!t.check('a right swipe onto a seeded liker raises the match overlay', matched, 'swipes=' + swipes)) return;

    const burst = await page.evaluate(function () {
      const overlay = document.querySelector('.match-burst');
      const lines = Array.prototype.map.call(overlay.querySelectorAll('.icebreaker'), function (node) {
        return node.textContent.trim();
      });
      return {
        modal: overlay.getAttribute('aria-modal') === 'true',
        heading: (overlay.querySelector('h2') || {}).textContent || '',
        lines: lines,
        focusInside: overlay.contains(document.activeElement)
      };
    });
    t.check('the overlay announces the match', /match/i.test(burst.heading), burst.heading.trim());
    t.check('the overlay is a modal dialog holding focus', burst.modal && burst.focusInside);
    t.check('the overlay offers icebreakers', burst.lines.length > 0, 'lines=' + burst.lines.length);
    // A template that leaked its own placeholder would read as a bug to a user.
    const unfilled = burst.lines.filter(function (line) { return /\{[a-z_]+\}/i.test(line); });
    t.check('every icebreaker is fully rendered', unfilled.length === 0, unfilled.join(' | '));

    // Taking an opener must land in the conversation with that text ready to send.
    const chosen = burst.lines[0];
    await page.locator('.match-burst .icebreaker').first().click();
    await page.waitForURL(h.pageUrl('matches'));
    await page.waitForSelector('#chat:not(.hidden)');
    const draft = await page.inputValue('#chat-input');
    t.check('the chosen opener arrives pre-filled in the composer', draft === chosen, draft);

    /* ---- the overlay arrives while the next card is being dragged ---- */

    // The deck moves on the moment a like is committed, and the overlay goes up
    // only when the write answers, so somebody can already be dragging the next
    // card when it does. The release then landed on a deck that cannot commit
    // under an overlay, and nothing put the card back: it stayed where the drag
    // left it, tilted and stamped "Like", with no swipe stored. A drag far
    // enough to commit is started, the held like is let through, and the
    // pointer comes up under the overlay.
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const me = await page.evaluate(function () { return window.ZC.auth.current.uid; });
    const dragLiker = await likerOnTop(page, h);
    if (!t.check('somebody who already liked this account can be brought to the top of the deck',
      !!dragLiker, String(dragLiker))) return;

    await holdSwipeWrites(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(function (was) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !!card && card.dataset.uid !== was;
    }, dragLiker, { timeout: 5000 });
    const dragged = await page.evaluate(function () {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      card.scrollIntoView({ block: 'center' });
      const box = card.getBoundingClientRect();
      return { uid: card.dataset.uid, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.mouse.move(dragged.x, dragged.y);
    await page.mouse.down();
    for (let i = 1; i <= 15; i += 1) await page.mouse.move(dragged.x + i * 12, dragged.y);
    // Proof the drag is live before the overlay arrives: a card already at
    // rest when the pointer comes up would pass the check below by itself.
    const midDrag = await page.evaluate(function (uid) {
      const card = document.querySelector('#deck-stack .swipe-card[data-uid="' + uid + '"]');
      const stamp = card && card.querySelector('.swipe-stamp.is-visible');
      return { moved: !!card && card.style.transform !== '', stamp: stamp ? stamp.textContent : null };
    }, dragged.uid);
    await page.evaluate(function () { window.__zcOpenSwipeGate(); });
    const overlaid = await page.waitForSelector('.match-burst', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    await page.mouse.up();
    const released = await page.evaluate(function (uid) {
      const card = document.querySelector('#deck-stack .swipe-card[data-uid="' + uid + '"]:not([data-exiting])');
      const stamp = card && card.querySelector('.swipe-stamp.is-visible');
      return {
        onTop: !!card && card === document.querySelector('#deck-stack .swipe-card:not([data-exiting])'),
        transform: card ? card.style.transform : null,
        stamp: stamp ? stamp.textContent : null
      };
    }, dragged.uid);
    await h.closeBurst(page);
    await releaseSwipeWrites(page);
    const draggedStored = await page.evaluate(function (args) {
      return window.ZC.store.getSwipes(args.me).then(function (list) {
        return list.some(function (swipe) { return swipe.to === args.uid; });
      });
    }, { me: me, uid: dragged.uid });
    t.check('a drag released under the match overlay springs back unstamped, and nothing is stored for it',
      midDrag.moved && midDrag.stamp === 'Like' && overlaid && released.onTop &&
        released.transform === '' && released.stamp === null && !draggedStored,
      JSON.stringify({ midDrag: midDrag, overlay: overlaid, released: released, stored: draggedStored }));

    /* ---- the overlay arrives while the shortcuts dialog is open ---- */

    // It used to open over the dialog and leave the dialog's focus trap
    // holding the keyboard. Escape closed the dialog and handed the focus to
    // the card underneath, where Escape reaches only the deck — which stands
    // down while an overlay is up — so the overlay could not be closed from
    // the keyboard at all, short of a Tab through every control behind it.
    const modalLiker = await likerOnTop(page, h);
    if (!t.check('and a second one, for the shortcuts dialog', !!modalLiker, String(modalLiker))) return;
    await holdSwipeWrites(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(function (was) {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      return !!card && card.dataset.uid !== was;
    }, modalLiker, { timeout: 5000 });
    await page.keyboard.press('Shift+Slash');
    const asked = await page.waitForSelector('.modal-backdrop', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    await page.evaluate(function () { window.__zcOpenSwipeGate(); });
    await page.waitForFunction(function () { return window.__zcSwipeAnswered === true; }, null, { timeout: 5000 });
    const layers = function () {
      return page.evaluate(function () {
        const burst = document.querySelector('.match-burst');
        return {
          dialog: !!document.querySelector('.modal-backdrop'),
          burst: !!burst,
          focusInBurst: !!burst && burst.contains(document.activeElement)
        };
      });
    };
    const answered = await layers();
    // The Escape is held rather than pressed: a second keydown before the
    // keyup is sent with `repeat` set, the way the operating system repeats a
    // key held down. The first one closes the dialog and raises the overlay,
    // and the repeat used to close the overlay too, before anybody had seen
    // its openers.
    await page.keyboard.down('Escape');
    const firstEscape = await layers();
    await page.keyboard.down('Escape');
    const heldEscape = await layers();
    await page.keyboard.up('Escape');
    t.check('a match that lands under the shortcuts dialog waits for it to close, then takes the focus',
      asked && answered.dialog && !answered.burst && !firstEscape.dialog && firstEscape.burst && firstEscape.focusInBurst,
      JSON.stringify({ dialogOpened: asked, whenTheMatchLanded: answered, afterEscape: firstEscape }));
    t.check('and the Escape that closed the dialog, held down, leaves the overlay up with the focus in it',
      firstEscape.burst && !heldEscape.dialog && heldEscape.burst && heldEscape.focusInBurst,
      JSON.stringify({ afterEscape: firstEscape, afterItsRepeat: heldEscape }));
    // And Escape closes it wherever the focus is. A click on its heading, where
    // nothing can take the focus, leaves the focus on <body>, and a handler on
    // the overlay itself never hears an Escape pressed there.
    if (heldEscape.burst) await page.click('.match-burst h2');
    const clicked = await page.evaluate(function () { return document.activeElement === document.body; });
    await page.keyboard.press('Escape');
    const secondEscape = await layers();
    t.check('and Escape closes the overlay, even once a click on its text has put the focus on the page',
      firstEscape.burst && clicked && !secondEscape.burst,
      JSON.stringify({ afterEscape: firstEscape, focusOnThePageAfterTheClick: clicked, afterTheNextEscape: secondEscape }));
    await releaseSwipeWrites(page);

    /* ---- a double-click on the Like button raises the overlay, and no more ---- */

    // The overlay goes up over the Like button (♥) as the like's write
    // answers, and in demo mode that is before a second click comes. With a
    // liker on top, a double-click on the button liked and raised the overlay
    // with its first click, and its second closed the overlay before anybody
    // had seen its openers, on "Keep swiping" at 390x844 and on the surround
    // at 1280x800. So, in a session of its own with a liker brought to the
    // top, the button is clicked, and once the overlay is up the second click
    // of the double-click is sent where the first was, with its count of 2,
    // as the browser counts a second click that comes that soon. Then "Keep
    // swiping" is pressed once, after the half second within which a press is
    // still the rest of the double-click (h.waitOutRun), as a person's is.
    const doubled = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const overlayNow = function () {
        return p.evaluate(function () {
          const burst = document.querySelector('.match-burst');
          return { burst: !!burst, focusInBurst: !!burst && burst.contains(document.activeElement) };
        });
      };
      try {
        await h.signIn(p, ctx.base);
        seen.liker = await likerOnTop(p, h);
        if (seen.liker) {
          await p.locator('#btn-like').scrollIntoViewIfNeeded();
          const box = await p.locator('#btn-like').boundingBox();
          await p.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
          await p.waitForSelector('.match-burst', { timeout: 5000 });
          await p.mouse.down({ clickCount: 2 });
          await p.mouse.up({ clickCount: 2 });
          seen.after = await overlayNow();
          await h.waitOutRun(p);
          if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).click();
          seen.pressed = await overlayNow();
        }
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const twice = doubled.seen;
    t.check('a double-click on the Like button with a liker on top raises the match overlay and goes no further: it stays up with the focus in it, and a press on Keep swiping then closes it',
      !twice.error && doubled.errors.length === 0 && !!twice.liker &&
        !!twice.after && twice.after.burst && twice.after.focusInBurst &&
        !!twice.pressed && !twice.pressed.burst,
      (twice.error ? twice.error + '; ' : '') +
        (doubled.errors.length ? doubled.errors.length + ' error(s); ' : '') +
        JSON.stringify({ liker: twice.liker || null, afterTheDoubleClick: twice.after || null, afterAPress: twice.pressed || null }) +
        (doubled.errors.length ? ' | ' + doubled.errors[0] : ''));

    // Nor do four quick presses on it go further, counted 1, 2, 3 and 1 as
    // Chromium counts four quick taps, starting again at 1 after 3. Four taps
    // at 390x844 with touch on closed the overlay with the fourth, on "Keep
    // swiping", and the same counts sent with the mouse closed it at both
    // sizes, on the surround at 1280x800. So, in a session of its own with a
    // liker brought to the top, the button is clicked, and once the overlay
    // is up and has finished popping in, the other three presses are sent
    // where the first was, 100 ms apart (h.pressRun): on "Keep swiping" at
    // 390x844 and on the surround at 1280x800, where they land on the overlay
    // at rest. Sent sooner, they landed on whatever it held there part way
    // in. The overlay has to be the one the first press raised: with the
    // clicks of the presses let go not stopped, the second closed it at
    // 390x844, and the third landed on the Like button and raised another,
    // for the next liker. Then, after the half second, "Keep swiping" is
    // pressed once.
    const fourTimes = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const overlayNow = function () {
        return p.evaluate(function () {
          const burst = document.querySelector('.match-burst');
          return {
            burst: !!burst,
            same: !!burst && burst === window.__zcFirstBurst,
            focusInBurst: !!burst && burst.contains(document.activeElement)
          };
        });
      };
      try {
        await h.signIn(p, ctx.base);
        seen.liker = await likerOnTop(p, h);
        if (seen.liker) {
          await p.locator('#btn-like').scrollIntoViewIfNeeded();
          const box = await p.locator('#btn-like').boundingBox();
          const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
          await p.mouse.click(at.x, at.y);
          await p.waitForSelector('.match-burst', { timeout: 5000 });
          await p.waitForFunction(function () {
            const burst = document.querySelector('.match-burst');
            window.__zcFirstBurst = burst;
            return !!burst && burst.getAnimations({ subtree: true }).every(function (animation) {
              return animation.playState === 'finished';
            });
          }, null, { timeout: 5000 });
          await h.pressRun(p, at, [2, 3, 1]);
          seen.after = await overlayNow();
          await h.waitOutRun(p);
          if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).click();
          seen.pressed = await overlayNow();
        }
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const four = fourTimes.seen;
    t.check('four quick presses on the Like button with a liker on top, counted 1, 2, 3 and 1 as Chromium counts quick taps, raise the match overlay and go no further: it stays up with the focus in it, and a press on Keep swiping then closes it',
      !four.error && fourTimes.errors.length === 0 && !!four.liker &&
        !!four.after && four.after.burst && four.after.same && four.after.focusInBurst &&
        !!four.pressed && !four.pressed.burst,
      (four.error ? four.error + '; ' : '') +
        (fourTimes.errors.length ? fourTimes.errors.length + ' error(s); ' : '') +
        JSON.stringify({ liker: four.liker || null, afterTheFourPresses: four.after || null, afterAPress: four.pressed || null }) +
        (fourTimes.errors.length ? ' | ' + fourTimes.errors[0] : ''));

    // Nor do two quick presses on it, each counted 1, the second 30px from
    // the first. Chromium counts a second tap 1 when it lands more than 20px
    // from the first, however soon it comes, and two taps on the Like button
    // 100 ms apart at 390x844 with touch on, the second 21 or 30px to its
    // left, closed the overlay with the second, on "Keep swiping". They still
    // did with the second tap let go only within 48px of the first in the
    // page's own coordinates: while the liked card flew out of the deck, the
    // page was laid out 1102px by 2385px wide and tall, with the part on the
    // screen in its middle, so the second tap came 827 to 836px from the
    // first there. So, in a session of its own with a liker brought to the
    // top, the button is pressed in its middle, and as soon as the overlay is
    // up a second press, counted 1, is made 30px from the first: at 390x844
    // as taps, in a session with touch on, and at 1280x800 with the mouse.
    // It goes to the right, the left, up or down, whichever comes first of
    // those the page says is on "Keep swiping" or on the surround, where a
    // press closes the overlay when nothing holds it back. A press on the
    // panel around them closes nothing either way, so it could not tell, and
    // one landed there: to the right was the surround at 1280x800 until the
    // deck was fitted to a laptop's window, and since then the Like button's
    // middle there is under the panel, and the press to its right came while
    // the panel was still popping in and landed on it. The page is asked once
    // the pop is finished, and to the right is then "Keep swiping" at both
    // sizes. It is asked where window.visualViewport puts the screen, as for
    // the tap where a finger's swipe went down below: at 390x844, while the
    // liked card flew out, the page was laid out 1102px by 2385px with the
    // screen 356px in and 761px down, and asked at the press's own
    // coordinates in the page it named the surround, while the tap landed on
    // "Keep swiping". It came 35 to 133 ms after the first; the check says
    // where it landed. The overlay has to be the one the first press raised.
    // Then, after the half second, "Keep swiping" is pressed once.
    const besideTwice = await (async function () {
      const touch = ctx.viewport.key === 'mobile';
      const s = await h.openSession(page.context().browser(), ctx.viewport, { touch: touch });
      const p = s.page;
      const seen = {};
      const overlayNow = function () {
        return p.evaluate(function () {
          const burst = document.querySelector('.match-burst');
          return {
            burst: !!burst,
            same: !!burst && burst === window.__zcFirstBurst,
            focusInBurst: !!burst && burst.contains(document.activeElement)
          };
        });
      };
      try {
        await h.signIn(p, ctx.base);
        seen.liker = await likerOnTop(p, h);
        if (seen.liker) {
          await p.locator('#btn-like').scrollIntoViewIfNeeded();
          const box = await p.locator('#btn-like').boundingBox();
          const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
          // Each press as the page hears it: its count, what it landed on, and
          // when, in milliseconds after the first.
          await p.evaluate(function () {
            window.__zcPresses = [];
            document.addEventListener('mousedown', function (event) {
              const node = event.target;
              const first = window.__zcPresses[0];
              window.__zcPresses.push({
                detail: event.detail,
                on: node.classList && node.classList.contains('match-burst') ? 'the surround' : (node.id || (node.textContent || '').trim()),
                ms: first ? Math.round(event.timeStamp - first.stamp) : 0,
                stamp: event.timeStamp
              });
            }, true);
          });
          if (touch) await p.touchscreen.tap(at.x, at.y);
          else await p.mouse.click(at.x, at.y);
          await p.waitForSelector('.match-burst', { timeout: 5000 });
          seen.toward = await p.evaluate(function (first) {
            const burst = document.querySelector('.match-burst');
            window.__zcFirstBurst = burst;
            if (!burst) return null;
            // The panel pops in, growing and rising for a third of a second,
            // so where it is now is not where it is when the press lands.
            // Finished now, it is where it stays.
            Array.prototype.forEach.call(burst.querySelectorAll('.match-burst-inner'), function (panel) {
              panel.getAnimations().forEach(function (animation) { animation.finish(); });
            });
            const sides = [['right', 30, 0], ['left', -30, 0], ['up', 0, -30], ['down', 0, 30]];
            const view = window.visualViewport;
            for (let i = 0; i < sides.length; i += 1) {
              const x = first.x + sides[i][1];
              const y = first.y + sides[i][2];
              const node = document.elementFromPoint(view.offsetLeft + x / view.scale, view.offsetTop + y / view.scale);
              const button = node && node.closest('button');
              if (node === burst || (button && burst.contains(button) && /Keep swiping/.test(button.textContent))) {
                return { side: sides[i][0], x: x, y: y };
              }
            }
            return null;
          }, at);
          if (seen.toward) {
            const second = { x: seen.toward.x, y: seen.toward.y };
            if (touch) await p.touchscreen.tap(second.x, second.y);
            else await h.pressRun(p, second, [1]);
          }
          seen.after = await overlayNow();
          seen.presses = await p.evaluate(function () {
            return window.__zcPresses.map(function (press) {
              return { detail: press.detail, on: press.on, ms: press.ms };
            });
          });
          await h.waitOutRun(p);
          const keep = p.locator('.match-burst button', { hasText: 'Keep swiping' });
          if (seen.after.burst) {
            if (touch) await keep.tap();
            else await keep.click();
          }
          seen.pressed = await overlayNow();
        }
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const beside = besideTwice.seen;
    const secondPress = (beside.presses || [])[1] || null;
    t.check('two quick presses on the Like button with a liker on top, each counted 1, the second 30px from the first on Keep swiping or the surround (taps with touch on at 390x844, clicks at 1280x800), raise the match overlay and go no further: it stays up with the focus in it, and a press on Keep swiping then closes it',
      !beside.error && besideTwice.errors.length === 0 && !!beside.liker &&
        !!beside.presses && beside.presses.length === 2 && beside.presses[0].detail === 1 &&
        !!secondPress && secondPress.detail === 1 && (secondPress.on === 'Keep swiping' || secondPress.on === 'the surround') &&
        !!beside.after && beside.after.burst && beside.after.same && beside.after.focusInBurst &&
        !!beside.pressed && !beside.pressed.burst,
      (beside.error ? beside.error + '; ' : '') +
        (besideTwice.errors.length ? besideTwice.errors.length + ' error(s); ' : '') +
        JSON.stringify({ liker: beside.liker || null, toward: beside.toward ? beside.toward.side : null, presses: beside.presses || null, afterTheTwoPresses: beside.after || null, afterAPress: beside.pressed || null }) +
        (besideTwice.errors.length ? ' | ' + besideTwice.errors[0] : ''));

    // Nor does a press where a drag of the card was let up. The overlay goes
    // up as the like's write answers, which in demo mode came 6 to 12 ms after
    // a drag with the mouse was let up, under the pointer. With a liker on
    // top, a drag of the card 180px to the right, then a press counted 1 where
    // it was let up, 100 ms after, closed the overlay at 390x844 and took the
    // focus out of it at 1280x800: the press before it was placed where it
    // went down, 180px away, and not also where it was let up. So, in a
    // session of its own with a liker brought to the top, the card is dragged
    // 180px to the right with the mouse, and as soon as the overlay is up one
    // press, counted 1, is made where the drag was let up. It came 25 to 120
    // ms after the release, and landed on the surround at 390x844 and on the
    // panel at 1280x800; the check says when, which has to be within the half
    // second, and where. The overlay has to be the one the drag raised. Then,
    // after the half second, "Keep swiping" is pressed once.
    const afterDrag = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const overlayNow = function () {
        return p.evaluate(function () {
          const burst = document.querySelector('.match-burst');
          return {
            burst: !!burst,
            same: !!burst && burst === window.__zcFirstBurst,
            focusInBurst: !!burst && burst.contains(document.activeElement)
          };
        });
      };
      try {
        await h.signIn(p, ctx.base);
        seen.liker = await likerOnTop(p, h);
        if (seen.liker) {
          const at = await p.evaluate(function () {
            const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
            card.scrollIntoView({ block: 'center' });
            const box = card.getBoundingClientRect();
            return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
          });
          // When the drag was let up, and the press after it as the page hears
          // it: its count, what it landed on, and when, in milliseconds after
          // the release.
          await p.evaluate(function () {
            window.__zcDrag = { up: null, press: null };
            document.addEventListener('mouseup', function (event) {
              if (window.__zcDrag.up === null) window.__zcDrag.up = event.timeStamp;
            }, true);
            document.addEventListener('mousedown', function (event) {
              if (window.__zcDrag.up === null || window.__zcDrag.press) return;
              const node = event.target;
              const has = function (name) { return !!node.classList && node.classList.contains(name); };
              window.__zcDrag.press = {
                detail: event.detail,
                on: has('match-burst') ? 'the surround' : has('match-burst-inner') ? 'the panel' : (node.id || (node.textContent || '').trim().slice(0, 40)),
                ms: Math.round(event.timeStamp - window.__zcDrag.up)
              };
            }, true);
          });
          await p.mouse.move(at.x, at.y);
          await p.mouse.down();
          for (let i = 1; i <= 15; i += 1) await p.mouse.move(at.x + i * 12, at.y);
          await p.mouse.up();
          await p.waitForSelector('.match-burst', { timeout: 5000 });
          await p.evaluate(function () { window.__zcFirstBurst = document.querySelector('.match-burst'); });
          await h.pressRun(p, { x: at.x + 180, y: at.y }, [1]);
          seen.after = await overlayNow();
          seen.press = await p.evaluate(function () { return window.__zcDrag.press; });
          await h.waitOutRun(p);
          if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).click();
          seen.pressed = await overlayNow();
        }
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const drag = afterDrag.seen;
    t.check('a drag of the card with a liker on top, made with the mouse and let up 180px to the right, raises the match overlay, and a press counted 1 where it was let up, within the half second, goes no further: the overlay stays up with the focus in it, and a press on Keep swiping then closes it',
      !drag.error && afterDrag.errors.length === 0 && !!drag.liker &&
        !!drag.press && drag.press.detail === 1 && drag.press.ms < 500 &&
        !!drag.after && drag.after.burst && drag.after.same && drag.after.focusInBurst &&
        !!drag.pressed && !drag.pressed.burst,
      (drag.error ? drag.error + '; ' : '') +
        (afterDrag.errors.length ? afterDrag.errors.length + ' error(s); ' : '') +
        JSON.stringify({ liker: drag.liker || null, press: drag.press || null, afterThePress: drag.after || null, afterAPress: drag.pressed || null }) +
        (afterDrag.errors.length ? ' | ' + afterDrag.errors[0] : ''));

    // Nor does a tap where a finger's swipe of the card lifted, at 390x844
    // with touch on. A finger's swipe sends pointer events and no mousedown
    // or mouseup, and while a press was heard by its mousedown and mouseup
    // alone, the swipe was no press at all: with a liker on top, a swipe
    // 150px to the right from 120px below the card's middle raised the
    // overlay under the finger, and a tap where it lifted, 193 to 341 ms
    // after, opened the conversation from the opener it landed on. Lifted on
    // "Open the conversation", a tap opened it too, and lifted on "Keep
    // swiping", a tap closed the overlay. So, in a session of its own with
    // touch on and a liker brought to the top, the card is swiped 150px to
    // the right from 120px below its middle, in 15 moves 16 ms apart sent as
    // touches (CDP Input.dispatchTouchEvent), and 150 ms after the finger
    // lifted, a tap is made where it lifted. It came 152 to 167 ms after the
    // lift, and landed on an opener; the check says when, which has to be
    // within the half second, and where. The overlay is read once the half
    // second has passed, so that a conversation the tap opened has had the
    // time to load: it has to be the one the swipe raised, with the focus in
    // it, and the page the dashboard still. Then "Keep swiping" is tapped
    // once.
    if (ctx.viewport.key === 'mobile') {
      const afterSwipe = await (async function () {
        const s = await h.openSession(page.context().browser(), ctx.viewport, { touch: true });
        const p = s.page;
        const seen = {};
        const overlayNow = function () {
          return p.evaluate(function () {
            const burst = document.querySelector('.match-burst');
            return {
              page: location.pathname + location.search,
              burst: !!burst,
              same: !!burst && burst === window.__zcFirstBurst,
              focusInBurst: !!burst && burst.contains(document.activeElement)
            };
          });
        };
        try {
          await h.signIn(p, ctx.base);
          seen.liker = await likerOnTop(p, h);
          if (seen.liker) {
            const from = await p.evaluate(function () {
              const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
              card.scrollIntoView({ block: 'center' });
              const box = card.getBoundingClientRect();
              return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) + 120 };
            });
            const to = { x: from.x + 150, y: from.y };
            // When the finger lifted, and the tap after it as the page hears
            // it: its count, what it landed on, and when, in milliseconds
            // after the lift. Kept in sessionStorage, which outlives a
            // navigation the tap makes.
            await p.evaluate(function () {
              window.__zcLift = null;
              document.addEventListener('pointerup', function (event) {
                if (window.__zcLift === null && event.pointerType === 'touch') window.__zcLift = event.timeStamp;
              }, true);
              document.addEventListener('mousedown', function (event) {
                if (window.__zcLift === null || sessionStorage.getItem('__zcSwipeTap')) return;
                const node = event.target;
                const has = function (name) { return !!node.classList && node.classList.contains(name); };
                sessionStorage.setItem('__zcSwipeTap', JSON.stringify({
                  detail: event.detail,
                  on: has('match-burst') ? 'the surround' : has('match-burst-inner') ? 'the panel' : (node.id || (node.textContent || '').trim().slice(0, 40)),
                  ms: Math.round(event.timeStamp - window.__zcLift)
                }));
              }, true);
            });
            const cdp = await p.context().newCDPSession(p);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
            for (let i = 1; i <= 15; i += 1) {
              await p.waitForTimeout(16);
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + i * 10, y: from.y }] });
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await p.waitForSelector('.match-burst', { timeout: 5000 });
            await p.evaluate(function () { window.__zcFirstBurst = document.querySelector('.match-burst'); });
            await p.waitForFunction(function () {
              return window.__zcLift !== null && performance.now() - window.__zcLift >= 150;
            }, null, { timeout: 5000 });
            await p.touchscreen.tap(to.x, to.y);
            await h.waitOutRun(p);
            seen.after = await overlayNow();
            seen.tap = await p.evaluate(function () { return JSON.parse(sessionStorage.getItem('__zcSwipeTap') || 'null'); });
            if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).tap();
            seen.tapped = await overlayNow();
          }
        } catch (err) {
          // Said by the check below.
          seen.error = String((err && err.message) || err).split('\n')[0];
        } finally {
          await s.context.close();
        }
        return { seen: seen, errors: s.errors.slice() };
      })();
      const swipe = afterSwipe.seen;
      t.check('a finger\'s swipe of the card with a liker on top, made at 390x844 with touch on and lifted 150px to the right, raises the match overlay, and a tap where the finger lifted, within the half second, goes no further: the overlay stays up with the focus in it and the page on the dashboard, and a tap on Keep swiping then closes it',
        !swipe.error && afterSwipe.errors.length === 0 && !!swipe.liker &&
          !!swipe.tap && swipe.tap.detail === 1 && swipe.tap.ms < 500 &&
          !!swipe.after && swipe.after.burst && swipe.after.same && swipe.after.focusInBurst &&
          h.pageUrl('dashboard').test(swipe.after.page) &&
          !!swipe.tapped && !swipe.tapped.burst,
        (swipe.error ? swipe.error + '; ' : '') +
          (afterSwipe.errors.length ? afterSwipe.errors.length + ' error(s); ' : '') +
          JSON.stringify({ liker: swipe.liker || null, tap: swipe.tap || null, afterTheTap: swipe.after || null, afterATap: swipe.tapped || null }) +
          (afterSwipe.errors.length ? ' | ' + afterSwipe.errors[0] : ''));

      // Nor does a tap where the finger went down. The swipe is placed where
      // the finger went down as well as where it lifted, and the check above
      // taps only where it lifted: with the swipe placed only where it
      // lifted, that check still passed, and 02 with it, every other check
      // at 390x844: 18 of 18 then, and 20 of 20 once the mouse check and the
      // right-to-left check below were added (20 of 21 with this one), while
      // a tap where the swipe went down, 150px from where it lifted and 153
      // to 167 ms after the lift, opened the conversation from the opener it
      // landed on. So, in a session of its own with touch on and a liker
      // brought to the top, the same swipe is made, and 150 ms after the
      // finger lifted, a tap is made where it went down. It has to
      // land where a press goes further when nothing holds it back: on a link
      // or a button of the overlay, which opens the conversation or, for
      // "Keep swiping", closes the overlay, or on the surround, which closes
      // it too. At 390x844 that is an opener. Once the overlay is up, the
      // card, 114 to 610px down the screen, lies under its panel, 127 to
      // 736px down, with the openers 372 to 583px down: "Keep swiping" begins
      // 49px below the card, and the surround reaches 13px into its top. The
      // panel's pop-in is finished as soon as the overlay is up, and the page
      // is asked what is under the spot. While the liked card flies out, the
      // page is laid out 1102px by 2385px with the part on the screen in its
      // middle, so the spot is looked up where window.visualViewport puts the
      // screen; looked up at its own coordinates in the page, it was on the
      // surround. The tap is made only where the page says a press goes
      // further, and has to land on what the page named. It came 152 to 169
      // ms after the lift, on "You're into Coffee too"; the check says when,
      // which has to be within the half second, and where. The page has to
      // let it go, as the window hears it: its mousedown prevented, and its
      // click kept from the window, which a click on an opener or on "Keep
      // swiping" reaches. That holds however soon a conversation the tap
      // opened would have loaded. Then, as above, the overlay is read once
      // the half second has passed, and "Keep swiping" is tapped once.
      const downSwipe = await (async function () {
        const s = await h.openSession(page.context().browser(), ctx.viewport, { touch: true });
        const p = s.page;
        const seen = {};
        const overlayNow = function () {
          return p.evaluate(function () {
            const burst = document.querySelector('.match-burst');
            return {
              page: location.pathname + location.search,
              burst: !!burst,
              same: !!burst && burst === window.__zcFirstBurst,
              focusInBurst: !!burst && burst.contains(document.activeElement)
            };
          });
        };
        try {
          await h.signIn(p, ctx.base);
          seen.liker = await likerOnTop(p, h);
          if (seen.liker) {
            const from = await p.evaluate(function () {
              const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
              card.scrollIntoView({ block: 'center' });
              const box = card.getBoundingClientRect();
              return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) + 120 };
            });
            // When the finger lifted, and the tap after it as the page hears
            // it: its count, what it landed on, whether a press there goes
            // further when nothing holds it back, and when, in milliseconds
            // after the lift. Kept in sessionStorage, which outlives a
            // navigation the tap makes. A spot the page is asked about is
            // told the same way.
            await p.evaluate(function () {
              window.__zcLift = null;
              window.__zcSpot = function (node) {
                const burst = document.querySelector('.match-burst');
                if (!burst || !node) return null;
                const control = node.closest ? node.closest('a, button') : null;
                return {
                  on: node === burst ? 'the surround' : node.classList && node.classList.contains('match-burst-inner') ? 'the panel'
                    : control ? (control.id || (control.textContent || '').trim().slice(0, 24)) : 'the panel\'s ' + node.tagName.toLowerCase(),
                  further: node === burst || (!!control && burst.contains(control))
                };
              };
              document.addEventListener('pointerup', function (event) {
                if (window.__zcLift === null && event.pointerType === 'touch') window.__zcLift = event.timeStamp;
              }, true);
              document.addEventListener('mousedown', function (event) {
                if (window.__zcLift === null || sessionStorage.getItem('__zcSwipeTap')) return;
                const spot = window.__zcSpot(event.target) || {};
                sessionStorage.setItem('__zcSwipeTap', JSON.stringify({
                  detail: event.detail,
                  on: spot.on || null,
                  further: !!spot.further,
                  ms: Math.round(event.timeStamp - window.__zcLift),
                  clicked: false
                }));
              }, true);
              // Whether the page let the tap go: its mousedown prevented, as
              // the window hears it once everything in the page has, and its
              // click kept from the window, which a click on an opener or on
              // "Keep swiping" reaches.
              const told = function (more) {
                const tap = JSON.parse(sessionStorage.getItem('__zcSwipeTap') || 'null');
                if (tap) sessionStorage.setItem('__zcSwipeTap', JSON.stringify(Object.assign(tap, more(tap))));
              };
              window.addEventListener('mousedown', function (event) {
                told(function (tap) { return tap.prevented === undefined ? { prevented: event.defaultPrevented } : {}; });
              });
              window.addEventListener('click', function () {
                told(function () { return { clicked: true }; });
              });
            });
            const cdp = await p.context().newCDPSession(p);
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
            for (let i = 1; i <= 15; i += 1) {
              await p.waitForTimeout(16);
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + i * 10, y: from.y }] });
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await p.waitForSelector('.match-burst', { timeout: 5000 });
            seen.spot = await p.evaluate(function (down) {
              const burst = document.querySelector('.match-burst');
              window.__zcFirstBurst = burst;
              if (!burst) return null;
              Array.prototype.forEach.call(burst.querySelectorAll('.match-burst-inner'), function (panel) {
                panel.getAnimations().forEach(function (animation) { animation.finish(); });
              });
              const view = window.visualViewport;
              return window.__zcSpot(document.elementFromPoint(view.offsetLeft + down.x / view.scale, view.offsetTop + down.y / view.scale));
            }, from);
            await p.waitForFunction(function () {
              return window.__zcLift !== null && performance.now() - window.__zcLift >= 150;
            }, null, { timeout: 5000 });
            if (seen.spot && seen.spot.further) await p.touchscreen.tap(from.x, from.y);
            await h.waitOutRun(p);
            seen.after = await overlayNow();
            seen.tap = await p.evaluate(function () { return JSON.parse(sessionStorage.getItem('__zcSwipeTap') || 'null'); });
            if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).tap();
            seen.tapped = await overlayNow();
          }
        } catch (err) {
          // Said by the check below.
          seen.error = String((err && err.message) || err).split('\n')[0];
        } finally {
          await s.context.close();
        }
        return { seen: seen, errors: s.errors.slice() };
      })();
      const down = downSwipe.seen;
      t.check('a finger\'s swipe of the card with a liker on top, made at 390x844 with touch on and lifted 150px to the right, raises the match overlay, and a tap where the finger went down, 150px from where it lifted, within the half second, on a link or a button of the overlay or on its surround, goes no further: the overlay stays up with the focus in it and the page on the dashboard, and a tap on Keep swiping then closes it',
        !down.error && downSwipe.errors.length === 0 && !!down.liker && !!down.spot && down.spot.further &&
          !!down.tap && down.tap.detail === 1 && down.tap.ms < 500 && down.tap.further && down.tap.on === down.spot.on &&
          down.tap.prevented === true && down.tap.clicked === false &&
          !!down.after && down.after.burst && down.after.same && down.after.focusInBurst &&
          h.pageUrl('dashboard').test(down.after.page) &&
          !!down.tapped && !down.tapped.burst,
        (down.error ? down.error + '; ' : '') +
          (downSwipe.errors.length ? downSwipe.errors.length + ' error(s); ' : '') +
          (down.spot && !down.spot.further ? 'where the swipe went down is ' + down.spot.on + ', where a press goes no further; ' : '') +
          (down.tap && down.spot && down.tap.on !== down.spot.on ? 'the tap landed on ' + down.tap.on + ', not on ' + down.spot.on + '; ' : '') +
          (down.tap && down.tap.clicked ? 'its click got to the window; ' : '') +
          JSON.stringify({ liker: down.liker || null, tap: down.tap || null, afterTheTap: down.after || null, spot: down.spot || null, afterATap: down.tapped || null }) +
          (downSwipe.errors.length ? ' | ' + downSwipe.errors[0] : ''));
    }

    // Nor does a press where a drag of the card went down, made with the
    // mouse, at both sizes. A drag is placed where it went down as well as
    // where it was let up (leftOverPresses in public/js/utils.js), and the
    // drag check above presses only where it was let up: with a drag placed
    // only where it was let up, that check still passed, and 02 with it, 20
    // checks of 20 at 390x844 and 18 of 18 at 1280x800, while a press where
    // the drag went down, 180px from where it was let up and 37 or 38 ms
    // after the release at 390x844, 65 or 72 ms at 1280x800, opened the
    // conversation from the opener it landed on, its click at the window.
    // So, in a session of its own with a liker brought to the top, the card
    // is dragged 180px to the right with the mouse from 120px below its
    // middle, in 15 moves, and as soon as the overlay is up its panel's
    // pop-in is finished and the page is asked what is under the spot where
    // the drag went down, as the check above asks for a finger's swipe: at
    // both sizes, an opener. One press, counted 1, is made there only where
    // the page says a press goes further when nothing holds it back, and has
    // to land on what the page named. In the runs made for this check and
    // its reviews it came 31 to 73 ms after the release at 390x844 and 60 to
    // 125 ms at 1280x800; the check says when, which has to be within the
    // half second, and where. The page has to let it go, as the window hears
    // it, as for the finger's tap above: its mousedown prevented, and its
    // click kept from the window. The overlay is read once the half second
    // has passed, so that a conversation the press opened has had the time
    // to load: it has to be the one the drag raised, with the focus in it,
    // and the page the dashboard still. Then "Keep swiping" is pressed once.
    const downDrag = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const overlayNow = function () {
        return p.evaluate(function () {
          const burst = document.querySelector('.match-burst');
          return {
            page: location.pathname + location.search,
            burst: !!burst,
            same: !!burst && burst === window.__zcFirstBurst,
            focusInBurst: !!burst && burst.contains(document.activeElement)
          };
        });
      };
      try {
        await h.signIn(p, ctx.base);
        seen.liker = await likerOnTop(p, h);
        if (seen.liker) {
          const from = await p.evaluate(function () {
            const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
            card.scrollIntoView({ block: 'center' });
            const box = card.getBoundingClientRect();
            return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) + 120 };
          });
          // When the drag was let up, and the press after it as the page
          // hears it: its count, what it landed on, whether a press there
          // goes further when nothing holds it back, and when, in
          // milliseconds after the release. Kept in sessionStorage, which
          // outlives a navigation the press makes. A spot the page is asked
          // about is told the same way.
          await p.evaluate(function () {
            window.__zcUp = null;
            window.__zcSpot = function (node) {
              const burst = document.querySelector('.match-burst');
              if (!burst || !node) return null;
              const control = node.closest ? node.closest('a, button') : null;
              return {
                on: node === burst ? 'the surround' : node.classList && node.classList.contains('match-burst-inner') ? 'the panel'
                  : control ? (control.id || (control.textContent || '').trim().slice(0, 24)) : 'the panel\'s ' + node.tagName.toLowerCase(),
                further: node === burst || (!!control && burst.contains(control))
              };
            };
            document.addEventListener('mouseup', function (event) {
              if (window.__zcUp === null) window.__zcUp = event.timeStamp;
            }, true);
            document.addEventListener('mousedown', function (event) {
              if (window.__zcUp === null || sessionStorage.getItem('__zcDragPress')) return;
              const spot = window.__zcSpot(event.target) || {};
              sessionStorage.setItem('__zcDragPress', JSON.stringify({
                detail: event.detail,
                on: spot.on || null,
                further: !!spot.further,
                ms: Math.round(event.timeStamp - window.__zcUp),
                clicked: false
              }));
            }, true);
            // Whether the page let the press go: its mousedown prevented, as
            // the window hears it once everything in the page has, and its
            // click kept from the window, which a click on an opener or on
            // "Keep swiping" reaches.
            const told = function (more) {
              const press = JSON.parse(sessionStorage.getItem('__zcDragPress') || 'null');
              if (press) sessionStorage.setItem('__zcDragPress', JSON.stringify(Object.assign(press, more(press))));
            };
            window.addEventListener('mousedown', function (event) {
              told(function (press) { return press.prevented === undefined ? { prevented: event.defaultPrevented } : {}; });
            });
            window.addEventListener('click', function () {
              told(function () { return { clicked: true }; });
            });
          });
          await p.mouse.move(from.x, from.y);
          await p.mouse.down();
          for (let i = 1; i <= 15; i += 1) await p.mouse.move(from.x + i * 12, from.y);
          await p.mouse.up();
          await p.waitForSelector('.match-burst', { timeout: 5000 });
          seen.spot = await p.evaluate(function (down) {
            const burst = document.querySelector('.match-burst');
            window.__zcFirstBurst = burst;
            if (!burst) return null;
            Array.prototype.forEach.call(burst.querySelectorAll('.match-burst-inner'), function (panel) {
              panel.getAnimations().forEach(function (animation) { animation.finish(); });
            });
            const view = window.visualViewport;
            return window.__zcSpot(document.elementFromPoint(view.offsetLeft + down.x / view.scale, view.offsetTop + down.y / view.scale));
          }, from);
          if (seen.spot && seen.spot.further) await h.pressRun(p, from, [1]);
          await h.waitOutRun(p);
          seen.after = await overlayNow();
          seen.press = await p.evaluate(function () { return JSON.parse(sessionStorage.getItem('__zcDragPress') || 'null'); });
          if (seen.after.burst) await p.locator('.match-burst button', { hasText: 'Keep swiping' }).click();
          seen.pressed = await overlayNow();
        }
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const dragDown = downDrag.seen;
    t.check('a drag of the card with a liker on top, made with the mouse and let up 180px to the right, raises the match overlay, and a press counted 1 where the drag went down, 180px from where it was let up, within the half second, on a link or a button of the overlay or on its surround, goes no further: the overlay stays up with the focus in it and the page on the dashboard, and a press on Keep swiping then closes it',
      !dragDown.error && downDrag.errors.length === 0 && !!dragDown.liker && !!dragDown.spot && dragDown.spot.further &&
        !!dragDown.press && dragDown.press.detail === 1 && dragDown.press.ms < 500 && dragDown.press.further &&
        dragDown.press.on === dragDown.spot.on && dragDown.press.prevented === true && dragDown.press.clicked === false &&
        !!dragDown.after && dragDown.after.burst && dragDown.after.same && dragDown.after.focusInBurst &&
        h.pageUrl('dashboard').test(dragDown.after.page) &&
        !!dragDown.pressed && !dragDown.pressed.burst,
      // What went wrong first, then the press as the page heard it: the
      // runner shows 160 characters.
      (dragDown.error ? dragDown.error + '; ' : '') +
        (downDrag.errors.length ? downDrag.errors.length + ' error(s); ' : '') +
        (dragDown.spot && !dragDown.spot.further ? 'where the drag went down is ' + dragDown.spot.on + ', where a press goes no further; ' : '') +
        (dragDown.press && dragDown.spot && dragDown.press.on !== dragDown.spot.on ? 'the press landed on ' + dragDown.press.on + ', not on ' + dragDown.spot.on + '; ' : '') +
        (dragDown.press && dragDown.press.clicked ? 'its click got to the window; ' : '') +
        (dragDown.after && !h.pageUrl('dashboard').test(dragDown.after.page) ? 'the press took the page to ' + dragDown.after.page + '; ' : '') +
        (dragDown.after && dragDown.after.burst && !dragDown.after.focusInBurst ? 'the press took the focus out of the overlay; ' : '') +
        'press ' + JSON.stringify(dragDown.press || null) + ' ' +
        JSON.stringify({ liker: dragDown.liker || null, afterThePress: dragDown.after || null, spot: dragDown.spot || null, afterAPress: dragDown.pressed || null }) +
        (downDrag.errors.length ? ' | ' + downDrag.errors[0] : ''));

    /* ---- a name and a place written right to left ---- */

    // The overlay's "You and <name> both said yes", and the toast that says a
    // second match is waiting, "It is also a match with <name>", quoted the
    // name with nothing around it, and "נועה ל." had its period drawn first,
    // at its right, where its reader starts, at 390x844 and at 1280x800. An
    // opener that quotes the place they wrote, "What’s the best thing about
    // …?", read "תל אביב, Israel" as "Israel , תל אביב" from the right at
    // 1280x800, and as ", תל אביב Israel" at 390x844, where the line broke
    // inside it. Everybody the deck could show is given that name and that
    // place, their coordinates kept, and no interests and no bio, so the
    // place is what the first opener is built from, and has liked this
    // account, so every like is a match. Two likes are made with their writes
    // held (holdSwipeWrites) and let go together: the first raises the
    // overlay, and the second says so in the toast. Each line is read with
    // the name or the place in its place (harness.quotedAsWritten), the toast
    // first, as it goes after three seconds. In a session of its own, because
    // everybody is renamed.
    const RTL_NAME = 'נועה ל.';
    const RTL_PLACE = 'תל אביב, Israel';
    const rtlBurst = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = { shown: [] };
      const read = async function (label, drawn) { seen.shown.push({ label: label, drawn: await drawn }); };
      // The line under `selector` that says `needle`, once it is up, tagged.
      const tagged = function (selector, needle, label) {
        return p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll(want.selector), function (node) {
            if (node.dataset.zcSaid || node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want.needle) === -1) return false;
            node.dataset.zcSaid = want.label;
            return true;
          });
        }, { selector: selector, needle: needle, label: label }, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
      };
      try {
        await h.signIn(p, ctx.base);
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          const me = window.ZC.auth.current.uid;
          return store.listCandidates(me, { limit: 1000 }).then(function (list) {
            return Promise.all(list.map(function (doc) {
              const at = doc.profile && doc.profile.location;
              const profile = { interests: [], bio: '' };
              if (at && typeof at.lat === 'number') profile.location = { label: want.place, lat: at.lat, lng: at.lng };
              return store.updateUser(doc.uid, { displayName: want.name, profile: profile }).then(function () {
                return store.recordSwipe(doc.uid, me, 'like');
              });
            }));
          });
        }, { name: RTL_NAME, place: RTL_PLACE });
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
        await holdSwipeWrites(p);
        // Every card carries the same name, so the deck is watched by uid.
        for (let i = 0; i < 2; i += 1) {
          const was = await topUid(p);
          await p.keyboard.press('ArrowRight');
          await p.waitForFunction(function (uid) {
            const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
            return !card || card.dataset.uid !== uid;
          }, was, { timeout: 5000 });
        }
        await releaseSwipeWrites(p);
        await read('toast', (await tagged('.toast-host .toast', 'also a match', 'toast'))
          ? h.quotedAsWritten(p, '.toast-host .toast[data-zc-said="toast"]', RTL_NAME) : null);
        await read('overlay', (await tagged('.match-burst .match-copy p', 'both said yes', 'overlay'))
          ? h.quotedAsWritten(p, '.match-burst [data-zc-said="overlay"]', RTL_NAME) : null);
        await read('opener', (await tagged('.match-burst .icebreaker', RTL_PLACE, 'opener'))
          ? h.quotedAsWritten(p, '.match-burst [data-zc-said="opener"]', RTL_PLACE) : null);
      } catch (err) {
        // Said by the check below.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const rtl = rtlBurst.seen;
    const asWritten = function (one) { return !!one.drawn && one.drawn.ok; };
    // The ones not drawn as written first, each as its reader reads it: the
    // runner shows 160 characters, which leaves no room for their lines.
    const rtlShown = rtl.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn) return one.label + ' not drawn';
      return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read);
    });
    t.check('the match overlay and the toast that says a second match is waiting draw a name written right to left in its own direction, and so does an opener the place it quotes',
      !rtl.error && rtl.shown.length === 3 && rtl.shown.every(asWritten) && rtlBurst.errors.length === 0,
      (rtl.error ? rtl.error + '; ' : '') + (rtlBurst.errors.length ? rtlBurst.errors[0] + '; ' : '') +
        'as their readers read them: ' + rtlShown.join(', '));
  }
};
