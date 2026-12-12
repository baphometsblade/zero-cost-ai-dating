/* Reporting someone from a conversation, seeing the report in Settings, and
   taking it back — the whole loop, because a report you cannot retract is a
   different product from the one the docs describe. Then the other branch the
   report dialog offers: accepting the block, which has to unmatch first and
   only then block, so a failed unmatch can never leave someone blocked behind
   a UI that said nothing went through. */
'use strict';

const DETAILS = 'Filed by the e2e suite; safe to ignore.';

/**
 * Wait for the confirm dialog whose body contains `needle`, then take it.
 * Accepting the block raises two dialogs with the same title and the same
 * button — the report's follow-up and endMatch's own confirmation — so they
 * are told apart by their wording rather than by waiting for a gap between
 * them that the DOM never actually shows. A dialog is read here, and
 * throughout this spec, as its reader sees it: the marks that set a quoted
 * name apart (U+2066 to U+2069, ZC.util.isolate) are not drawn, and are left
 * out of what is read. Its "Block and unmatch" is pressed once the half second
 * has passed within which a press is still the rest of the run before it: at
 * 390x844 the confirmation's opens where the offer's was, and a press on it
 * 266 to 367 ms after the one on the offer, as these came, is the rest of a
 * double-click (leftOverPresses in public/js/utils.js), as a person's second
 * decision is not.
 * @param {Object} page a Playwright Page
 * @param {Object} h the harness
 * @param {string} needle a phrase unique to the dialog being answered
 * @returns {Promise<string>} the dialog's body, as it was when it was taken
 */
async function confirmBlock(page, h, needle) {
  const said = await page.waitForFunction(function (text) {
    const body = document.querySelector('.modal-backdrop .modal-body');
    const seen = body ? body.textContent.replace(/[\u2066-\u2069]/g, '') : '';
    return !!body && seen.indexOf(text) !== -1 && seen.trim();
  }, needle);
  const body = await said.jsonValue();
  await h.waitOutRun(page);
  await h.clickModalAction(page, 'Block and unmatch');
  return body;
}

module.exports = {
  title: 'Reporting a user, retracting it, and blocking',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const subject = (await page.locator('#match-list .match-row .match-row-name').first().textContent()).trim();
    await page.locator('#match-list .match-row').first().click();
    await page.waitForSelector('#chat:not(.hidden)');

    /* ---- file the report ---- */
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'Report');
    await page.waitForSelector('.modal-backdrop select.select');
    const reasons = await page.locator('.modal-backdrop select.select option').count();
    t.check('the report dialog offers the store\'s reason list', reasons > 1, 'reasons=' + reasons);
    // It has no primary button, and the shared dialog used to fall back to its
    // "Send report": the repeat of an Enter held on Report filed one under the
    // first reason in the list. A dialog that asks a question starts on it.
    const reportFocus = await page.evaluate(function () {
      const active = document.activeElement;
      return active ? active.tagName + (active.tagName === 'BUTTON' ? ' ' + active.textContent.trim() : '') : null;
    });
    t.check('the report dialog opens on its reason, not on Send report',
      reportFocus === 'SELECT', 'focus: ' + JSON.stringify(reportFocus));

    await page.selectOption('.modal-backdrop select.select', { index: 1 });
    const reason = await page.inputValue('.modal-backdrop select.select');
    await page.fill('.modal-backdrop textarea.textarea', DETAILS);
    await h.clickModalAction(page, 'Send report');

    // Reporting offers to block as well; decline, so the conversation stays
    // and the retraction below has something to undo.
    await page.waitForSelector('.modal-backdrop .modal-title');
    t.check('reporting offers to block as well',
      /^Block /.test((await page.textContent('.modal-backdrop .modal-title')).trim()));
    await h.clickModalAction(page, 'Cancel');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });

    /* ---- it shows up in Settings ---- */
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#reports-list li');
    const listed = await page.evaluate(function () {
      const items = document.querySelectorAll('#reports-list li');
      return { count: items.length, text: items.length ? items[0].textContent : '' };
    });
    t.check('the report appears in Settings', listed.count === 1, 'rows=' + listed.count);
    t.check('the report names who and why',
      listed.text.indexOf(subject) !== -1 && listed.text.indexOf(DETAILS) !== -1,
      'reason=' + reason);

    /* ---- and can be taken back ---- */
    await page.locator('#reports-list li button').first().click();
    // A confirmation whose only commitment is destructive opens on Cancel, so
    // the Enter that pressed Retract cannot answer it by repeating.
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const retractFocus = await page.evaluate(function () {
      const active = document.activeElement;
      return active ? (active.textContent || active.tagName).trim() : null;
    });
    t.check('the retract confirmation opens on Cancel, not on Retract it',
      retractFocus === 'Cancel', 'focus: ' + JSON.stringify(retractFocus));
    await h.clickModalAction(page, 'Retract it');
    await page.waitForFunction(function () {
      return document.querySelectorAll('#reports-list li').length === 0;
    });
    const status = await page.evaluate(function () {
      return document.getElementById('reports-status').textContent.trim();
    });
    t.check('retracting empties the list and says so', /have not reported/i.test(status), status);

    const remaining = await page.evaluate(function () {
      return window.ZC.store.getMyReports(window.ZC.auth.current.uid).then(function (list) { return list.length; });
    });
    t.check('the retraction reaches the store, not just the DOM', remaining === 0, 'stored=' + remaining);

    /* ---- a report about an account this page can no longer see ---- */
    // Reports outlive their subject's account, and since an unmatch records
    // the ender's pass, a subject who ended the conversation and then paused
    // is one the rules no longer show the reporter either. The page cannot
    // tell the two apart (both come back as no face at all), so the name it
    // gives has to be true of both, and "a deleted account" was not.
    const unseen = await page.evaluate(function () {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      return store.reportUser(me, 'gil-abernathy', 'other', '').then(function () {
        return store.deleteAccountData('gil-abernathy');
      });
    }).then(async function () {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#reports-list li strong');
      return page.evaluate(function () { return document.querySelector('#reports-list li strong').textContent; });
    });
    t.check('a report about an account it can no longer see names it as that, not as deleted',
      unseen === 'an account you can no longer see', JSON.stringify(unseen));
    // Withdrawn again, so the counts below are about the report this spec is following.
    await page.evaluate(function () {
      return window.ZC.store.retractReport(window.ZC.auth.current.uid, 'gil-abernathy');
    });

    /* ---- a filing that fails must not also take away the block ---- */

    // The catch used to `return`, so the one person whose report did not go through
    // was also the one denied the protective action they could still take. Nothing in
    // the suite reached this branch, because the store's report write does not fail on
    // its own — so the failure is injected at the facade, which is the seam both
    // adapters share.
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    await page.locator('#match-list .match-row').first().click();
    await page.waitForSelector('#chat:not(.hidden)');
    // matches.js logs the rejection, which is the correct behaviour and would
    // otherwise fail this spec's own zero-console-error check. Declared narrowly and
    // closed again below, so nothing else can hide inside the window.
    ctx.session.expectConsoleError(/Could not file the report/);
    await page.evaluate(function () {
      window.ZC.store.reportUser = function () {
        return Promise.reject(new Error('That report could not be filed.'));
      };
    });
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'Report');
    await page.waitForSelector('.modal-backdrop select.select');
    await page.selectOption('.modal-backdrop select.select', { index: 1 });
    await page.fill('.modal-backdrop textarea.textarea', DETAILS);
    await h.clickModalAction(page, 'Send report');

    // The toast is read BEFORE the dialog wait, not after: toasts fade, and with the
    // early `return` restored the dialog wait burns five seconds first, so a check that
    // read it afterwards would fail for the wrong reason and say nothing useful.
    await page.waitForSelector('.toast-host .toast');
    const failToast = await page.evaluate(function () {
      const host = document.querySelector('.toast-host');
      return host ? host.textContent.trim() : '';
    });
    t.check('a failed filing says so rather than claiming the report went through',
      /could not be filed/i.test(failToast), failToast);

    // Bounded, and the absence is the finding: with the early `return` back in place
    // the dialog never opens, and an unbounded wait would report that as a 20-second
    // timeout on "spec ran to completion" rather than as the check that names it.
    const offered = await page.waitForSelector('.modal-backdrop .modal-title', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    const offerTitle = offered ? (await page.textContent('.modal-backdrop .modal-title')).trim() : '';
    t.check('a report that could not be filed still offers the block',
      offered && /^Block /.test(offerTitle),
      offered ? offerTitle : 'no dialog opened — the failure branch returned early, so the ' +
        'one person whose report did not go through is also the one denied the block');
    if (offered) {
      await h.clickModalAction(page, 'Cancel');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    }
    ctx.session.expectConsoleError(null);
    // No reload here: the block below navigates to matches.html itself, and a fresh
    // document is what drops the injected `reportUser` along with everything else.

    /* ---- a report that settles while a message is still sending ---- */

    // A message and a report each ask before the page is left while they are on
    // their way, and in firebase mode with no connection both wait for it, so both
    // can be out at once. Each adding and taking away the one listener for itself
    // would let the report, settling first, take the question away from the
    // message still sending, and leaving would lose the message without asking. In
    // demo mode nothing waits, so the send is held at the facade, the seam the
    // failure above is injected at, and the report still fails at once.
    ctx.session.expectConsoleError(/Could not file the report/);
    await page.evaluate(function () {
      window.ZC.store.sendMessage = function () { return new Promise(function () {}); };
    });
    await page.fill('#chat-input', 'Still on its way.');
    await page.click('#chat-send');
    await page.waitForSelector('#chat-send[aria-busy="true"]');
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'Report');
    await page.waitForSelector('.modal-backdrop select.select');
    await page.selectOption('.modal-backdrop select.select', { index: 1 });
    await h.clickModalAction(page, 'Send report');
    // The block is offered once the report has settled.
    await page.waitForSelector('.modal-backdrop .modal-title');
    await h.clickModalAction(page, 'Cancel');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    ctx.session.expectConsoleError(null);
    const stillAsked = [];
    const recordAsked = function (dialog) { stillAsked.push(dialog.type()); };
    page.on('dialog', recordAsked);
    try {
      await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    } finally {
      page.off('dialog', recordAsked);
    }
    t.check('a report that settles while a message is still sending leaves the page asking before it is left',
      stillAsked.length === 1 && stillAsked[0] === 'beforeunload', JSON.stringify(stillAsked));

    /* ---- a notice that cannot be said is not a filing that failed ---- */

    // The filing starts first, and the notice that it is waiting for the
    // connection (ZC.app.whileOffline) second. Both sat in one try, so a
    // notice that threw had the catch say the report could not be filed while
    // the filing was still on its way, and that filing's own answer went to
    // nothing. whileOffline says nothing in demo mode, so its failure is
    // injected where reportUser asks for it, and the filing goes through.
    // The page just loaded drops the held send above.
    await page.waitForSelector('#match-list .match-row');
    await page.locator('#match-list .match-row').first().click();
    await page.waitForSelector('#chat:not(.hidden)');
    await page.evaluate(function () {
      window.ZC.app.whileOffline = function () { throw new Error('The notice could not be put on the page.'); };
    });
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'Report');
    await page.waitForSelector('.modal-backdrop select.select');
    await page.selectOption('.modal-backdrop select.select', { index: 1 });
    await h.clickModalAction(page, 'Send report');
    // Read before the dialog is answered: toasts leave on a timer.
    await page.waitForSelector('.toast-host .toast');
    const noticeLost = await page.evaluate(function () {
      const host = document.querySelector('.toast-host');
      return host ? host.textContent.trim() : '';
    });
    const offeredStill = await page.waitForSelector('.modal-backdrop .modal-title', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    if (offeredStill) {
      await h.clickModalAction(page, 'Cancel');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    }
    // What was filed, then withdrawn, so the counts below are about the report
    // this spec is following.
    const filedAnyway = await page.evaluate(function () {
      const store = window.ZC.store;
      const me = window.ZC.auth.current.uid;
      return store.getMyReports(me).then(function (list) {
        const about = list.map(function (report) { return report.about; });
        return Promise.all(about.map(function (them) { return store.retractReport(me, them); }))
          .then(function () { return about.length; });
      });
    });
    t.check('a notice that cannot be shown does not make a report that went through read as not filed',
      /the report has been filed/.test(noticeLost) && !/could not be filed/.test(noticeLost) &&
        offeredStill && filedAnyway === 1,
      JSON.stringify(noticeLost) + '; the block ' + (offeredStill ? 'offered' : 'not offered') +
        '; ' + filedAnyway + ' report(s) stored');

    /* ---- reports that settle together offer the block one at a time ---- */

    // In firebase mode with no connection, a report sent and then another, about
    // someone else, are both held until it comes back, and then settle together.
    // Each offered the block at once: both dialogs opened, the second over the
    // first, and the focus trap of each pulled the focus back into its own, which
    // fired the other's, until the page threw "Maximum call stack size exceeded".
    // Demo mode holds nothing, so both are held at the facade, as the send above
    // was, and let go together. Then one more is let go while the Report dialog
    // for the other person is open, since an offer can settle over any dialog.
    // The one offer accepted has its confirmation cancelled and the others are
    // turned down, so nothing here is stored and nobody is blocked.
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');
    const both = await page.evaluate(function () {
      window.__zcHeld = [];
      window.ZC.store.reportUser = function () {
        return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
      };
      return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row .match-row-name'), function (node) {
        return node.textContent.trim();
      });
    });
    const openReport = async function (name) {
      if (await page.locator('#chat-back').isVisible()) await page.click('#chat-back');
      await page.locator('#match-list .match-row', { hasText: name }).first().click();
      await page.waitForSelector('#chat:not(.hidden)');
      await page.click('#chat-menu');
      await h.clickModalAction(page, 'Report');
      await page.waitForSelector('.modal-backdrop select.select');
    };
    const sendHeld = async function (name) {
      await openReport(name);
      await page.selectOption('.modal-backdrop select.select', { index: 1 });
      await h.clickModalAction(page, 'Send report');
      await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    };
    const letGo = function () {
      return page.evaluate(function () {
        window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
      });
    };
    // Each dialog open at each turn, top last, as its title and the first word
    // of its body (an offer's "Also", the confirmation's "Blocking"), answered
    // on top as `pick` says, until none is left. Bounded: a turn with no dialog
    // ends it. Each is answered once the half second has passed within which
    // a press is still the rest of the run before it (h.waitOutRun): the next
    // dialog opens with its buttons where the last one's were, and at 390x844
    // the second offer's Cancel, pressed 270 ms after the confirmation's, where
    // it was, was the rest of a double-click, as a person's answer is not.
    const inTurn = async function (pick) {
      const turns = [];
      for (let turn = 0; turn < 6; turn += 1) {
        const any = await page.waitForSelector('.modal-backdrop .modal-foot', { timeout: 1500 })
          .then(function () { return true; }, function () { return false; });
        if (!any) break;
        const open = await page.evaluate(function () {
          return Array.prototype.map.call(document.querySelectorAll('.modal-backdrop .modal'), function (node) {
            return node.querySelector('.modal-title').textContent.replace(/[\u2066-\u2069]/g, '').trim() + ' ' +
              node.querySelector('.modal-body').textContent.trim().split(' ')[0];
          });
        });
        turns.push(open);
        const tops = await page.$$('.modal-backdrop');
        const top = tops[tops.length - 1];
        const label = pick(open[open.length - 1]);
        await h.waitOutRun(page);
        await page.locator('.modal-backdrop').nth(tops.length - 1)
          .locator('.modal-foot button', { hasText: new RegExp('^' + label + '$') }).click();
        await page.waitForFunction(function (node) { return !node.isConnected; }, top);
      }
      return turns;
    };
    const oneAtATime = function (turns, want) {
      return turns.length === want.length && turns.every(function (open, i) {
        return open.length === 1 && open[0] === want[i];
      });
    };
    const first = both[0];
    const second = both[1];
    let errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    // The first person's offer is accepted, so the confirmation it leads to is
    // the next dialog, and cancelled.
    const together = await inTurn(function (top) {
      return top === 'Block ' + first + '? Also' ? 'Block and unmatch' : 'Cancel';
    });
    const togetherErrors = ctx.session.errors.length - errorsBefore;
    t.check('two reports that settle together offer the block one at a time: the first person, the confirmation accepting that asks, then the second person',
      oneAtATime(together, ['Block ' + first + '? Also', 'Block ' + first + '? Blocking', 'Block ' + second + '? Also']) &&
        togetherErrors === 0,
      JSON.stringify(together) + '; ' + togetherErrors + ' error(s)');

    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await openReport(second);
    await letGo();
    const overDialog = await inTurn(function () { return 'Cancel'; });
    const overErrors = ctx.session.errors.length - errorsBefore;
    t.check('an offer to block that settles while another dialog is open waits for that one to close, rather than opening over it',
      oneAtATime(overDialog, ['Report ' + second + ' Tell', 'Block ' + first + '? Also']) && overErrors === 0,
      JSON.stringify(overDialog) + '; ' + overErrors + ' error(s)');

    // The dialogs open, as inTurn reads them, and where the focus is: a button
    // by its label, anything else by its tag, and either one with the dialog it
    // is in, or the page. On this page, or on the one given.
    const layers = function (where) {
      return (where || page).evaluate(function () {
        const open = Array.prototype.map.call(document.querySelectorAll('.modal-backdrop .modal'), function (node) {
          return node.querySelector('.modal-title').textContent.replace(/[\u2066-\u2069]/g, '').trim() + ' ' +
            node.querySelector('.modal-body').textContent.trim().split(' ')[0];
        });
        const active = document.activeElement;
        const dialog = active && active.closest('.modal');
        const what = !active ? 'nothing' : active.tagName === 'BUTTON'
          ? '"' + (active.getAttribute('aria-label') || active.textContent.trim()) + '"'
          : active.tagName;
        return {
          open: open,
          focus: what + ' in ' + (dialog ? dialog.querySelector('.modal-title').textContent.replace(/[\u2066-\u2069]/g, '').trim() : 'the page')
        };
      });
    };

    // A press beside a dialog closes it, and the dialog that waited for it
    // opens before the browser has finished with that press. The browser then
    // took the focus out of the new dialog, since the press was on nothing
    // that can take the focus, and left it on <body>, where Escape did nothing
    // until a Tab brought the focus back into the dialog. So two offers are
    // let go together, and the first is closed by a press on its backdrop,
    // halfway between the window's top-left corner and the dialog's.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const beforePress = await layers();
    const box = await page.locator('.modal-backdrop .modal').first().boundingBox();
    const at = { x: Math.round(box.x / 2) + 2, y: Math.max(4, Math.round(box.y / 2)) };
    const onBackdrop = await page.evaluate(function (point) {
      const node = document.elementFromPoint(point.x, point.y);
      return !!node && node.classList.contains('modal-backdrop');
    }, at);
    await page.mouse.click(at.x, at.y);
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterPress = await layers();
    await page.keyboard.press('Escape');
    const afterEscape = await layers();
    // Whatever is still open is turned down, so one failure here is not the
    // cause of the next.
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const pressErrors = ctx.session.errors.length - errorsBefore;
    t.check('a press beside the first of two offers closes it, and the second opens with the focus on its Cancel, where a fresh Escape closes it',
      beforePress.open.length === 1 && beforePress.open[0] === 'Block ' + first + '? Also' && onBackdrop &&
        afterPress.open.length === 1 && afterPress.open[0] === 'Block ' + second + '? Also' &&
        afterPress.focus === '"Cancel" in Block ' + second + '?' &&
        afterEscape.open.length === 0 && pressErrors === 0,
      'after the press ' + JSON.stringify(afterPress) + ', after Escape ' + JSON.stringify(afterEscape.open) + ', ' +
        pressErrors + ' error(s); before it ' + JSON.stringify(beforePress) +
        (onBackdrop ? '' : '; the press was not on the backdrop'));

    // A double-click there. The second offer opens where the first was, laid
    // out alike, so the second press of a double-click beside the first
    // landed on the second offer's backdrop and closed that one too, before
    // anybody had read it. A double-tap at 390x844 did the same, measured with
    // touch on, which these sessions do not have. So two offers are let go
    // together again, and the first is double-clicked beside, at the same
    // place as above; then a press there, a fresh one, is made beside the
    // second, once the half second has passed within which it would still be
    // the rest of the double-click (h.waitOutRun), as a person's would.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const beforeDouble = await layers();
    const firstBox = await page.locator('.modal-backdrop .modal').first().boundingBox();
    const beside = { x: Math.round(firstBox.x / 2) + 2, y: Math.max(4, Math.round(firstBox.y / 2)) };
    const besideBackdrop = await page.evaluate(function (point) {
      const node = document.elementFromPoint(point.x, point.y);
      return !!node && node.classList.contains('modal-backdrop');
    }, beside);
    await page.mouse.dblclick(beside.x, beside.y);
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterDouble = await layers();
    await h.waitOutRun(page);
    await page.mouse.click(beside.x, beside.y);
    const afterSingle = await layers();
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const doubleErrors = ctx.session.errors.length - errorsBefore;
    t.check('a double-click beside the first of two offers closes only the first: the second stays up with the focus on its Cancel, and a press beside it then closes it',
      beforeDouble.open.length === 1 && beforeDouble.open[0] === 'Block ' + first + '? Also' && besideBackdrop &&
        afterDouble.open.length === 1 && afterDouble.open[0] === 'Block ' + second + '? Also' &&
        afterDouble.focus === '"Cancel" in Block ' + second + '?' &&
        afterSingle.open.length === 0 && doubleErrors === 0,
      'after the double-click ' + JSON.stringify(afterDouble) + ', after a press ' + JSON.stringify(afterSingle.open) + ', ' +
        doubleErrors + ' error(s); before it ' + JSON.stringify(beforeDouble) +
        (besideBackdrop ? '' : '; the press was not on the backdrop'));

    // A double-click on the first offer's Cancel, rather than beside it. The
    // second offer opens with its Cancel where the first's was, so the second
    // click of the double-click turned the second down too, before anybody had
    // read it: measured at 390x844 and at 1280x800, and the same on the
    // first's ×. The second click carried `detail` 2. So two offers are let go
    // together again, the first's Cancel is double-clicked, and then, once the
    // half second has passed within which a press is still the rest of the
    // double-click (h.waitOutRun), the second's Cancel is pressed once.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const beforeCancels = await layers();
    const cancelBox = await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).boundingBox();
    await page.mouse.dblclick(Math.round(cancelBox.x + cancelBox.width / 2), Math.round(cancelBox.y + cancelBox.height / 2));
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterCancels = await layers();
    await h.waitOutRun(page);
    if (afterCancels.open.length) await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).click();
    const afterCancelPress = await layers();
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const cancelErrors = ctx.session.errors.length - errorsBefore;
    t.check('a double-click on the Cancel of the first of two offers turns only that one down: the second stays up with the focus on its Cancel, and a press on its Cancel then turns it down',
      beforeCancels.open.length === 1 && beforeCancels.open[0] === 'Block ' + first + '? Also' &&
        afterCancels.open.length === 1 && afterCancels.open[0] === 'Block ' + second + '? Also' &&
        afterCancels.focus === '"Cancel" in Block ' + second + '?' &&
        afterCancelPress.open.length === 0 && cancelErrors === 0,
      'after the double-click ' + JSON.stringify(afterCancels) + ', after a press ' + JSON.stringify(afterCancelPress.open) + ', ' +
        cancelErrors + ' error(s); before it ' + JSON.stringify(beforeCancels));

    // Four quick presses there, beside the first of two offers, counted 1, 2,
    // 3 and 1. Chromium counts quick taps that way, starting again at 1 after
    // 3, and the fourth of four taps beside the first offer, counted 1, closed
    // the second too, before anybody had read it: measured at 390x844 with
    // touch on, and with the same counts sent with the mouse. So two offers are
    // let go together again and the first is pressed beside four times, 100 ms
    // apart, as h.pressRun sends them; then, after the half second, a press
    // there, a fresh one, is made beside the second.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await h.waitOutRun(page);
    const beforeFour = await layers();
    const fourBox = await page.locator('.modal-backdrop .modal').first().boundingBox();
    const besideFour = { x: Math.round(fourBox.x / 2) + 2, y: Math.max(4, Math.round(fourBox.y / 2)) };
    const fourOnBackdrop = await page.evaluate(function (point) {
      const node = document.elementFromPoint(point.x, point.y);
      return !!node && node.classList.contains('modal-backdrop');
    }, besideFour);
    await h.pressRun(page, besideFour, [1, 2, 3, 1]);
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterFour = await layers();
    await h.waitOutRun(page);
    await page.mouse.click(besideFour.x, besideFour.y);
    const afterFourPress = await layers();
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const fourErrors = ctx.session.errors.length - errorsBefore;
    t.check('four quick presses beside the first of two offers, counted 1, 2, 3 and 1 as Chromium counts quick taps, close only the first: the second stays up with the focus on its Cancel, and a press beside it then closes it',
      beforeFour.open.length === 1 && beforeFour.open[0] === 'Block ' + first + '? Also' && fourOnBackdrop &&
        afterFour.open.length === 1 && afterFour.open[0] === 'Block ' + second + '? Also' &&
        afterFour.focus === '"Cancel" in Block ' + second + '?' &&
        afterFourPress.open.length === 0 && fourErrors === 0,
      'after the four presses ' + JSON.stringify(afterFour) + ', after a press ' + JSON.stringify(afterFourPress.open) + ', ' +
        fourErrors + ' error(s); before them ' + JSON.stringify(beforeFour) +
        (fourOnBackdrop ? '' : '; the presses were not on the backdrop'));

    // Four quick presses on the first offer's Cancel, counted the same way. The
    // fourth of four taps there, counted 1, turned the second offer down, at
    // 390x844 with touch on and with the same counts sent with the mouse. Here
    // the fourth lands 30px along the button from the other three, as a
    // finger's can, so that it is let go for following a press of the run that
    // was let go, not for landing where that one did. Then, after the half
    // second, the second's Cancel is pressed once.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await h.waitOutRun(page);
    const beforeFourCancels = await layers();
    const fourCancelBox = await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).boundingBox();
    const fourCancelAt = { x: Math.round(fourCancelBox.x + fourCancelBox.width / 2), y: Math.round(fourCancelBox.y + fourCancelBox.height / 2) };
    const fourCancelOff = { x: fourCancelAt.x + 30, y: fourCancelAt.y };
    const offOnCancel = await page.evaluate(function (point) {
      const node = document.elementFromPoint(point.x, point.y);
      return !!node && node.tagName === 'BUTTON' && node.textContent.trim() === 'Cancel';
    }, fourCancelOff);
    await h.pressRun(page, [fourCancelAt, fourCancelAt, fourCancelAt, fourCancelOff], [1, 2, 3, 1]);
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterFourCancels = await layers();
    await h.waitOutRun(page);
    if (afterFourCancels.open.length) await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).click();
    const afterFourCancelPress = await layers();
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const fourCancelErrors = ctx.session.errors.length - errorsBefore;
    t.check('four quick presses on the Cancel of the first of two offers, counted 1, 2, 3 and 1, the fourth 30px along the button, turn only that one down: the second stays up with the focus on its Cancel, and a press on its Cancel then turns it down',
      beforeFourCancels.open.length === 1 && beforeFourCancels.open[0] === 'Block ' + first + '? Also' && offOnCancel &&
        afterFourCancels.open.length === 1 && afterFourCancels.open[0] === 'Block ' + second + '? Also' &&
        afterFourCancels.focus === '"Cancel" in Block ' + second + '?' &&
        afterFourCancelPress.open.length === 0 && fourCancelErrors === 0,
      'after the four presses ' + JSON.stringify(afterFourCancels) + ', after a press ' + JSON.stringify(afterFourCancelPress.open) + ', ' +
        fourCancelErrors + ' error(s); before them ' + JSON.stringify(beforeFourCancels) +
        (offOnCancel ? '' : '; the fourth press was not on Cancel'));

    // Two quick presses on the first offer's Cancel, each counted 1, the
    // second 30px along the button. Chromium counts a second tap 1 when it
    // lands more than 20px from the first, however soon it comes, and the
    // second of two taps 100 ms apart, 25px along the first offer's Cancel,
    // turned the second offer down too, before anybody had read it: measured
    // at 390x844 with touch on, and the same with two presses counted 1 and 1
    // sent with the mouse, 21px apart, at both sizes. So two offers are let go
    // together again, and the first's Cancel is pressed twice, 100 ms apart
    // (h.pressRun), the second time 30px along it; then, after the half
    // second, the second's Cancel is pressed once.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await h.waitOutRun(page);
    const beforeTwoCancels = await layers();
    const twoCancelBox = await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).boundingBox();
    const twoCancelAt = { x: Math.round(twoCancelBox.x + twoCancelBox.width / 2), y: Math.round(twoCancelBox.y + twoCancelBox.height / 2) };
    const twoCancelAlong = { x: twoCancelAt.x + 30, y: twoCancelAt.y };
    const alongOnCancel = await page.evaluate(function (point) {
      const node = document.elementFromPoint(point.x, point.y);
      return !!node && node.tagName === 'BUTTON' && node.textContent.trim() === 'Cancel';
    }, twoCancelAlong);
    await h.pressRun(page, [twoCancelAt, twoCancelAlong], [1, 1]);
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterTwoCancels = await layers();
    await h.waitOutRun(page);
    if (afterTwoCancels.open.length) await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Cancel$/ }).click();
    const afterTwoCancelPress = await layers();
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const twoCancelErrors = ctx.session.errors.length - errorsBefore;
    t.check('two quick presses on the Cancel of the first of two offers, each counted 1, the second 30px along the button, turn only that one down: the second stays up with the focus on its Cancel, and a press on its Cancel then turns it down',
      beforeTwoCancels.open.length === 1 && beforeTwoCancels.open[0] === 'Block ' + first + '? Also' && alongOnCancel &&
        afterTwoCancels.open.length === 1 && afterTwoCancels.open[0] === 'Block ' + second + '? Also' &&
        afterTwoCancels.focus === '"Cancel" in Block ' + second + '?' &&
        afterTwoCancelPress.open.length === 0 && twoCancelErrors === 0,
      'after the two presses ' + JSON.stringify(afterTwoCancels) + ', after a press ' + JSON.stringify(afterTwoCancelPress.open) + ', ' +
        twoCancelErrors + ' error(s); before them ' + JSON.stringify(beforeTwoCancels) +
        (alongOnCancel ? '' : '; the second press was not on Cancel'));

    // A double-click on an offer's "Block and unmatch". Its second click went
    // on into the confirmation that accepting the offer opens, and pressed
    // that one's "Block and unmatch" too: the person was blocked and
    // unmatched with no second decision, at 390x844, where both are sheets
    // along the bottom of the window, and at 1280x800 while the offer was
    // still sliding in, as it is when it is double-clicked here. A double-tap
    // at 390x844 did the same, measured with touch on, which these sessions do
    // not have. At 1280x800, with the offer settled, the second click landed
    // beside the confirmation's buttons and took the focus off its Cancel. So
    // one offer is let go and its "Block and unmatch" double-clicked, and then,
    // once the half second has passed within which a press is still the rest
    // of the double-click (h.waitOutRun), the confirmation's "Block and
    // unmatch" is pressed once, which has to block. The offer is let go only
    // once the half second after Send report has passed too, and is
    // double-clicked as soon as it is up: at 390x844 its "Block and unmatch"
    // is 31px from where Send report was pressed, and a double-click made 20
    // to 28 ms after that press was let go whole, as the rest of its run. In
    // a session of its own, since it blocks one of the two seeded matches,
    // and the branch below needs both.
    const doubled = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const blocked = function () {
        return p.evaluate(function () {
          return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (user) {
            return (user && user.blocked) || [];
          });
        });
      };
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        // The first row's person, to report.
        seen.reported = await p.evaluate(function () {
          window.__zcHeld = [];
          window.ZC.store.reportUser = function () {
            return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
          };
          const row = document.querySelector('#match-list .match-row');
          return window.ZC.store.getMatches(window.ZC.auth.current.uid).then(function (list) {
            const match = list.filter(function (item) { return item.matchId === row.dataset.matchId; })[0];
            return { uid: match ? match.otherUid : null, name: row.querySelector('.match-row-name').textContent.trim() };
          });
        });
        await p.locator('#match-list .match-row').first().click();
        await p.waitForSelector('#chat:not(.hidden)');
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'Report');
        await p.waitForSelector('.modal-backdrop select.select');
        await p.selectOption('.modal-backdrop select.select', { index: 1 });
        await h.clickModalAction(p, 'Send report');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        await h.waitOutRun(p);
        await p.evaluate(function () {
          window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
        });
        await p.waitForSelector('.modal-backdrop .modal-foot');
        seen.before = await layers(p);
        const box = await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).boundingBox();
        await p.mouse.dblclick(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
        await p.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body');
          return !!body && /^Blocking /.test(body.textContent.trim());
        }, null, { timeout: 5000 }).catch(function () {});
        seen.after = await layers(p);
        seen.blockedAfter = await blocked();
        if (seen.after.open.length) {
          await h.waitOutRun(p);
          await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).click();
          // The toast that says the unmatch and the block both went through.
          seen.settled = await p.waitForFunction(function () {
            const host = document.querySelector('.toast-host');
            return !!host && /is blocked and the match is gone/.test(host.textContent);
          }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        }
        seen.pressed = await layers(p);
        seen.blocked = await blocked();
      } catch (err) {
        // Said by the check below, so the branch after it still runs.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const twice = doubled.seen;
    const twiceTitle = 'Block ' + ((twice.reported && twice.reported.name) || '?') + '?';
    t.check('a double-click on an offer\'s "Block and unmatch" goes no further than the confirmation it opens: that stays up with the focus on its Cancel and nobody is blocked, and a press on its "Block and unmatch" then blocks',
      !twice.error && doubled.errors.length === 0 &&
        !!twice.before && twice.before.open.length === 1 && twice.before.open[0] === twiceTitle + ' Also' &&
        !!twice.after && twice.after.open.length === 1 && twice.after.open[0] === twiceTitle + ' Blocking' &&
        twice.after.focus === '"Cancel" in ' + twiceTitle &&
        !!twice.blockedAfter && twice.blockedAfter.length === 0 &&
        twice.settled === true && !!twice.pressed && twice.pressed.open.length === 0 &&
        !!twice.blocked && twice.blocked.length === 1 && twice.blocked[0] === twice.reported.uid,
      (twice.error ? twice.error + '; ' : '') +
        (doubled.errors.length ? doubled.errors.length + ' error(s); ' : '') +
        'after the double-click ' + JSON.stringify(twice.after || null) + ', blocked ' + JSON.stringify(twice.blockedAfter || null) +
        '; after a press ' + JSON.stringify(twice.pressed ? twice.pressed.open : null) + ', blocked ' + JSON.stringify(twice.blocked || null) +
        ', settled ' + twice.settled + '; before it ' + JSON.stringify(twice.before || null) +
        (doubled.errors.length ? ' | ' + doubled.errors[0] : ''));

    // Four quick presses on an offer's "Block and unmatch", counted 1, 2, 3 and
    // 1. The fourth of four taps there, counted 1, pressed the "Block and
    // unmatch" of the confirmation that the first opened, and the person was
    // blocked and unmatched with no second decision: measured at 390x844 with
    // touch on, in demo mode and in firebase mode, and with the same counts
    // sent with the mouse at both sizes. Then two quick presses on one spot of
    // the next offer's, each counted 1: a press that comes within half a second
    // after the one before it was let up, where that one landed, is the rest of
    // its run whatever its count, as the fourth tap is, which Chromium counts
    // 1. Then two more on the first person's offer again, each counted 1, the
    // second 45px along the button. Chromium counts a second tap 1 when it
    // lands more than 20px from the first, however soon it comes, and the
    // second of two taps 100 ms apart, 21 to 45px along an offer's "Block and
    // unmatch", pressed the confirmation's and blocked and unmatched the person
    // with no second decision: measured at 390x844 with touch on, in demo mode
    // and in firebase mode, and with two presses counted 1 and 1 sent with the
    // mouse, 21 or 30px apart, at both sizes. Then two more on one spot of the
    // next offer's, the first held down 700 ms and the second, counted 1, going
    // down 100 ms after the first was let up. The half second was counted from
    // when the press before went down, and the confirmation opens when it is
    // let up, so with the first held 450 or 700 ms the second pressed the
    // confirmation's "Block and unmatch" and blocked and unmatched the person
    // with no second decision, at both sizes. Then two more on the first
    // person's offer again, the first held down 700 ms and let up 60px along
    // the button from where it went down, still on it, and the second, counted
    // 1, going down where the first was let up, 100 ms after. Only where the
    // press before went down was counted, so the second pressed the
    // confirmation's "Block and unmatch" and blocked and unmatched the person
    // with no second decision, at both sizes, and so it did with the first held
    // 100 ms. Each offer is read for the half second before the first press,
    // and each confirmation turned down with a press on its Cancel after the
    // half second. In a session of its own, since a press that got through
    // would block one of the two seeded matches, and the branch below needs
    // both.
    const ran = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      const blocked = function () {
        return p.evaluate(function () {
          return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (user) {
            return (user && user.blocked) || [];
          });
        });
      };
      // The offer for `name`, a run on its "Block and unmatch" with the
      // counts given, the last press `along` px further along the button than
      // the others, the first held down `hold` ms and let up `slide` px to the
      // left along the button, where the presses after it go down (none of
      // these if not given), and what that left: who was blocked before the
      // run, after it, and once the confirmation had been turned down, and
      // whether the last press, and where the first was let up, were on the
      // button.
      const offerAndRun = async function (name, counts, along, hold, slide) {
        const out = { name: name, blockedBefore: await blocked() };
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator('#match-list .match-row', { hasText: name }).first().click();
        await p.waitForSelector('#chat:not(.hidden)');
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'Report');
        await p.waitForSelector('.modal-backdrop select.select');
        await p.selectOption('.modal-backdrop select.select', { index: 1 });
        await h.clickModalAction(p, 'Send report');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        await p.evaluate(function () {
          window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
        });
        await p.waitForSelector('.modal-backdrop .modal-foot');
        await h.waitOutRun(p);
        out.before = await layers(p);
        const box = await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).boundingBox();
        const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        const spots = counts.map(function (count, i) {
          const x = middle.x - (i ? slide || 0 : 0) + (i === counts.length - 1 ? along || 0 : 0);
          return { x: x, y: middle.y };
        });
        const letUp = slide ? { x: middle.x - slide, y: middle.y } : null;
        const onButton = function (point) {
          return p.evaluate(function (spot) {
            const node = document.elementFromPoint(spot.x, spot.y);
            return !!node && node.tagName === 'BUTTON' && node.textContent.trim() === 'Block and unmatch';
          }, point);
        };
        out.lastOnButton = await onButton(spots[spots.length - 1]);
        if (letUp) out.letUpOnButton = await onButton(letUp);
        await h.pressRun(p, spots, counts, 100, hold, letUp);
        await p.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body');
          return !!body && /^Blocking /.test(body.textContent.trim());
        }, null, { timeout: 5000 }).catch(function () {});
        out.after = await layers(p);
        out.blocked = await blocked();
        if (out.after.open.length) {
          await h.waitOutRun(p);
          await h.clickModalAction(p, 'Cancel');
          await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        }
        out.blockedAtEnd = await blocked();
        return out;
      };
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        const people = await p.evaluate(function () {
          window.__zcHeld = [];
          window.ZC.store.reportUser = function () {
            return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
          };
          return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row .match-row-name'), function (node) {
            return node.textContent.trim();
          });
        });
        seen.four = await offerAndRun(people[0], [1, 2, 3, 1]);
        seen.two = await offerAndRun(people[1], [1, 1]);
        seen.along = await offerAndRun(people[0], [1, 1], 45);
        seen.held = await offerAndRun(people[1], [1, 1], 0, 700);
        seen.slid = await offerAndRun(people[0], [1, 1], 0, 700, 60);
      } catch (err) {
        // Said by the checks below, so the branch after them still runs.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const went = ran.seen;
    // Whether a run left the confirmation up with the focus on its Cancel and
    // nobody more blocked, then or once it was turned down, and what it left,
    // for the check's line.
    const goesNoFurther = function (run) {
      const title = 'Block ' + ((run && run.name) || '?') + '?';
      return !!run && !!run.before && run.before.open.length === 1 && run.before.open[0] === title + ' Also' &&
        !!run.after && run.after.open.length === 1 && run.after.open[0] === title + ' Blocking' &&
        run.after.focus === '"Cancel" in ' + title && !!run.blockedBefore && !!run.blocked && !!run.blockedAtEnd &&
        run.blocked.length === run.blockedBefore.length && run.blockedAtEnd.length === run.blockedBefore.length;
    };
    const ranLine = function (run) {
      return (went.error ? went.error + '; ' : '') +
        (ran.errors.length ? ran.errors.length + ' error(s); ' : '') +
        'after the presses ' + JSON.stringify((run && run.after) || null) + ', blocked ' + JSON.stringify((run && run.blocked) || null) +
        ' (before them ' + JSON.stringify((run && run.blockedBefore) || null) + ', once turned down ' + JSON.stringify((run && run.blockedAtEnd) || null) +
        '); before them ' + JSON.stringify((run && run.before) || null) +
        (ran.errors.length ? ' | ' + ran.errors[0] : '');
    };
    t.check('four quick presses on an offer\'s "Block and unmatch", counted 1, 2, 3 and 1 as Chromium counts quick taps, go no further than the confirmation it opens: that stays up with the focus on its Cancel, and nobody is blocked',
      !went.error && ran.errors.length === 0 && goesNoFurther(went.four),
      ranLine(went.four));
    t.check('two quick presses on one spot of an offer\'s "Block and unmatch", each counted 1, go no further than the confirmation it opens either: that stays up with the focus on its Cancel, and nobody is blocked',
      !went.error && ran.errors.length === 0 && goesNoFurther(went.two),
      ranLine(went.two));
    t.check('two quick presses on an offer\'s "Block and unmatch", each counted 1, the second 45px along the button, go no further than the confirmation it opens either: that stays up with the focus on its Cancel, and nobody is blocked',
      !went.error && ran.errors.length === 0 && !!went.along && went.along.lastOnButton === true && goesNoFurther(went.along),
      ranLine(went.along) + (went.along && went.along.lastOnButton !== true ? '; the second press was not on "Block and unmatch"' : ''));
    t.check('two presses on one spot of an offer\'s "Block and unmatch", the first held down 700 ms and the second, counted 1, going down 100 ms after the first was let up, go no further than the confirmation it opens either: that stays up with the focus on its Cancel, and nobody is blocked',
      !went.error && ran.errors.length === 0 && goesNoFurther(went.held),
      ranLine(went.held));
    t.check('two presses on an offer\'s "Block and unmatch", the first held down 700 ms and let up 60px along the button from where it went down, and the second, counted 1, going down where the first was let up, 100 ms after, go no further than the confirmation it opens either: that stays up with the focus on its Cancel, and nobody is blocked',
      !went.error && ran.errors.length === 0 && !!went.slid && went.slid.letUpOnButton === true && goesNoFurther(went.slid),
      ranLine(went.slid) + (went.slid && went.slid.letUpOnButton !== true ? '; the first press was not let up on "Block and unmatch"' : ''));

    // An Escape held down on the dialog an offer waits behind, here the
    // conversation's menu. The press closes the menu and the offer opens
    // during that same keydown, so the repeats that follow land on the offer,
    // and the first of them closed it too, before anybody had read it. Held as
    // 02-match-burst holds it: a second keydown before the keyup is sent with
    // `repeat` set, the way the operating system repeats a key held down.
    errorsBefore = ctx.session.errors.length;
    await sendHeld(first);
    if (await page.locator('#chat-back').isVisible()) await page.click('#chat-back');
    await page.locator('#match-list .match-row', { hasText: second }).first().click();
    await page.waitForSelector('#chat:not(.hidden)');
    await page.click('#chat-menu');
    await page.waitForSelector('.modal-backdrop .modal-foot');
    await letGo();
    const behindMenu = await layers();
    await page.keyboard.down('Escape');
    const afterPressed = await layers();
    await page.keyboard.down('Escape');
    const afterRepeat = await layers();
    await page.keyboard.up('Escape');
    if (await page.locator('.modal-backdrop').count()) await inTurn(function () { return 'Cancel'; });
    const heldErrors = ctx.session.errors.length - errorsBefore;
    const waited = 'Block ' + first + '? Also';
    t.check('an Escape held on the dialog an offer waits behind closes that dialog, and its repeat leaves the offer up with the focus in it',
      behindMenu.open.length === 1 && behindMenu.open[0] === second + ' Read' &&
        afterPressed.open.length === 1 && afterPressed.open[0] === waited &&
        afterRepeat.open.length === 1 && afterRepeat.open[0] === waited &&
        afterRepeat.focus === '"Cancel" in Block ' + first + '?' && heldErrors === 0,
      'after the press ' + JSON.stringify(afterPressed) + ', after its repeat ' + JSON.stringify(afterRepeat.open) + ', ' +
        heldErrors + ' error(s); before it ' + JSON.stringify(behindMenu.open));

    // An Enter held on the first of two offers. The press turns it down, and
    // the second opens during that same press with the focus on its Cancel,
    // so the repeats land on the second, and the first of them turned it down
    // before anybody had read it. Held as above, with four repeats, each
    // counted where it lands by a listener on the window, which hears each key
    // before the page does, so that a Playwright that stopped sending them
    // could not pass this by sending none. Then a fresh Enter, pressed and let
    // go, has to turn the second down. Whatever is left is closed with
    // Escape, which closes any of the dialogs the repeats could have opened.
    errorsBefore = ctx.session.errors.length;
    await page.evaluate(function () {
      window.__zcEnterRepeats = [];
      if (window.__zcEnterRepeatsHeard) return;
      window.__zcEnterRepeatsHeard = true;
      window.addEventListener('keydown', function (event) {
        if (!event.repeat || event.key !== 'Enter') return;
        const dialog = event.target && event.target.closest ? event.target.closest('.modal') : null;
        window.__zcEnterRepeats.push(dialog
          ? dialog.querySelector('.modal-title').textContent.replace(/[\u2066-\u2069]/g, '').trim()
          : 'the page');
      }, true);
    });
    await sendHeld(first);
    await sendHeld(second);
    await letGo();
    await page.waitForSelector('.modal-backdrop .modal-foot');
    const beforeEnter = await layers();
    await page.keyboard.down('Enter');
    await page.waitForFunction(function (title) {
      const open = document.querySelector('.modal-backdrop .modal-title');
      return !!open && open.textContent.replace(/[\u2066-\u2069]/g, '').trim() === title;
    }, 'Block ' + second + '?', { timeout: 5000 }).catch(function () {});
    const afterEnter = await layers();
    for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    const afterEnterRepeats = await layers();
    const enterRepeats = await page.evaluate(function () { return window.__zcEnterRepeats.slice(); });
    await page.keyboard.press('Enter');
    const afterFreshEnter = await layers();
    for (let i = 0; i < 3 && await page.locator('.modal-backdrop').count(); i += 1) await page.keyboard.press('Escape');
    const enterErrors = ctx.session.errors.length - errorsBefore;
    const secondTitle = 'Block ' + second + '?';
    t.check('an Enter held on the first of two offers turns that one down, and its repeats leave the second up with the focus on its Cancel, where a fresh Enter turns it down',
      beforeEnter.open.length === 1 && beforeEnter.open[0] === 'Block ' + first + '? Also' &&
        beforeEnter.focus === '"Cancel" in Block ' + first + '?' &&
        afterEnter.open.length === 1 && afterEnter.open[0] === secondTitle + ' Also' &&
        afterEnterRepeats.open.length === 1 && afterEnterRepeats.open[0] === secondTitle + ' Also' &&
        afterEnterRepeats.focus === '"Cancel" in ' + secondTitle &&
        enterRepeats.length === 4 && enterRepeats.every(function (where) { return where === secondTitle; }) &&
        afterFreshEnter.open.length === 0 && enterErrors === 0,
      'after the repeats ' + JSON.stringify(afterEnterRepeats) + ', repeats in ' + JSON.stringify(enterRepeats) +
        ', after a fresh Enter ' + JSON.stringify(afterFreshEnter.open) + ', ' + enterErrors + ' error(s); after the press ' +
        JSON.stringify(afterEnter) + '; before it ' + JSON.stringify(beforeEnter));

    // An Enter held on the conversation's menu while an offer waits behind
    // it. The press answers the menu, and what opens next opens during that
    // press: the offer, when the press is on the menu's Close, and the card
    // that View profile opens, which the offer then waits behind. The offer
    // takes only a fresh Enter, and so do the menu and the card. Without
    // that, the first repeat answered whatever had opened: the offer's
    // Cancel, turning the block down before anybody had read it (round 29,
    // on its pages track), or the card's Close, shutting the card, after
    // which the offer opened and took the repeats after that (measured on
    // round 30's merged tree at 390x844 and at 1280x800: the repeat 500 ms
    // after the press clicked Close). And an Enter held on ⋯ went on through
    // the menu it opened: round 29 counted 20 turns of ⋯, View profile and
    // the card's Close in 60 repeats. Held as above, each repeat counted
    // where it lands, by dialog, with the menu and the card told apart,
    // since both are titled with the name. Then a fresh Enter has to answer
    // what is on top, and what was waiting has to open with the focus on its
    // Cancel. Nobody is blocked by any of it.
    await page.evaluate(function () {
      window.__zcMenuRepeats = [];
      if (window.__zcMenuRepeatsHeard) return;
      window.__zcMenuRepeatsHeard = true;
      window.__zcDialogNamed = function (dialog) {
        const title = dialog.querySelector('.modal-title').textContent.replace(/[⁦-⁩]/g, '').trim();
        if (dialog.querySelector('.modal-body .swipe-card')) return title + ' card';
        if (/^Read their full card/.test(dialog.querySelector('.modal-body').textContent.trim())) return title + ' menu';
        return title;
      };
      window.addEventListener('keydown', function (event) {
        if (!event.repeat || event.key !== 'Enter') return;
        const dialog = event.target && event.target.closest ? event.target.closest('.modal') : null;
        window.__zcMenuRepeats.push(dialog ? window.__zcDialogNamed(dialog) : 'the page');
      }, true);
    });
    // The dialogs open, top last, and where the focus is, as layers() reads
    // them, with each dialog named as the repeats are.
    const dialogsNamed = function () {
      return page.evaluate(function () {
        const active = document.activeElement;
        const dialog = active && active.closest('.modal');
        const what = !active ? 'nothing' : active.tagName === 'BUTTON'
          ? '"' + (active.getAttribute('aria-label') || active.textContent.trim()) + '"'
          : active.tagName;
        return {
          open: Array.prototype.map.call(document.querySelectorAll('.modal-backdrop .modal'), window.__zcDialogNamed),
          focus: what + ' in ' + (dialog ? window.__zcDialogNamed(dialog) : 'the page')
        };
      });
    };
    const blockedNow = function () {
      return page.evaluate(function () {
        return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (doc) {
          return (doc && doc.blocked) || [];
        });
      });
    };
    // Holds Enter on what has the focus: the press, then four repeats, then
    // the key let up. Says what was open after the press, after the repeats,
    // and where each repeat landed.
    const holdEnter = async function (opened) {
      await page.evaluate(function () { window.__zcMenuRepeats = []; });
      await page.keyboard.down('Enter');
      await page.waitForFunction(function (want) {
        const open = document.querySelectorAll('.modal-backdrop .modal');
        return open.length > 0 && window.__zcDialogNamed(open[open.length - 1]) === want;
      }, opened, { timeout: 5000 }).catch(function () {});
      const pressed = await dialogsNamed();
      for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      return {
        pressed: pressed,
        held: await dialogsNamed(),
        repeats: await page.evaluate(function () { return window.__zcMenuRepeats.slice(); })
      };
    };
    // Sends a report about the first person, held, opens the second person's
    // conversation and its menu, and lets the report go: the offer to block
    // waits behind the menu. Says what was open then.
    const offerBehindMenu = async function () {
      await sendHeld(first);
      if (await page.locator('#chat-back').isVisible()) await page.click('#chat-back');
      await page.locator('#match-list .match-row', { hasText: second }).first().click();
      await page.waitForSelector('#chat:not(.hidden)');
      await page.click('#chat-menu');
      await page.waitForSelector('.modal-backdrop .modal-foot');
      await letGo();
      // The offer is asked for once the report has settled.
      await page.waitForTimeout(300);
      return dialogsNamed();
    };
    const waitingTitle = 'Block ' + first + '?';
    const menuOf = second + ' menu';
    const cardOf = second + ' card';
    const blockedBefore = await blockedNow();

    errorsBefore = ctx.session.errors.length;
    const closeBehind = await offerBehindMenu();
    await page.locator('.modal-backdrop .modal-foot button', { hasText: /^Close$/ }).focus();
    const closeFocus = (await dialogsNamed()).focus;
    const onClose = await holdEnter(waitingTitle);
    const closeBlocked = await blockedNow();
    await page.keyboard.press('Enter');
    const closeFresh = await dialogsNamed();
    for (let i = 0; i < 3 && await page.locator('.modal-backdrop').count(); i += 1) await page.keyboard.press('Escape');
    const closeErrors = ctx.session.errors.length - errorsBefore;
    t.check('an Enter held on the Close of the conversation\'s menu while an offer to block waits behind it closes the menu, and its repeats leave the offer up, unanswered, with the focus on its Cancel and nobody blocked, where a fresh Enter turns it down',
      closeBehind.open.length === 1 && closeBehind.open[0] === menuOf && closeFocus === '"Close" in ' + menuOf &&
        onClose.pressed.open.length === 1 && onClose.pressed.open[0] === waitingTitle &&
        onClose.held.open.length === 1 && onClose.held.open[0] === waitingTitle && onClose.held.focus === '"Cancel" in ' + waitingTitle &&
        onClose.repeats.length === 4 && onClose.repeats.every(function (where) { return where === waitingTitle; }) &&
        closeBlocked.length === blockedBefore.length && closeFresh.open.length === 0 && closeErrors === 0,
      'after the repeats ' + JSON.stringify(onClose.held) + ', repeats in ' + JSON.stringify(onClose.repeats) +
        ', blocked ' + closeBlocked.length + ' (' + blockedBefore.length + ' before), after a fresh Enter ' +
        JSON.stringify(closeFresh.open) + ', ' + closeErrors + ' error(s); after the press ' + JSON.stringify(onClose.pressed.open) +
        '; behind ' + JSON.stringify(closeBehind) + ', pressed on ' + closeFocus);

    errorsBefore = ctx.session.errors.length;
    const profileBehind = await offerBehindMenu();
    const onProfile = await holdEnter(cardOf);
    await page.keyboard.press('Enter');
    const profileShut = await dialogsNamed();
    await page.keyboard.press('Enter');
    const profileFresh = await dialogsNamed();
    const profileBlocked = await blockedNow();
    for (let i = 0; i < 3 && await page.locator('.modal-backdrop').count(); i += 1) await page.keyboard.press('Escape');
    const profileErrors = ctx.session.errors.length - errorsBefore;
    t.check('and one held on the menu\'s View profile, where the menu puts the focus, opens the card and leaves it up, its repeats answering nothing, with the offer waiting behind it; a fresh Enter shuts the card, and the offer opens with the focus on its Cancel',
      profileBehind.open.length === 1 && profileBehind.open[0] === menuOf && profileBehind.focus === '"View profile" in ' + menuOf &&
        onProfile.pressed.open.length === 1 && onProfile.pressed.open[0] === cardOf &&
        onProfile.held.open.length === 1 && onProfile.held.open[0] === cardOf && onProfile.held.focus === '"Close" in ' + cardOf &&
        onProfile.repeats.length === 4 && onProfile.repeats.every(function (where) { return where === cardOf; }) &&
        profileShut.open.length === 1 && profileShut.open[0] === waitingTitle && profileShut.focus === '"Cancel" in ' + waitingTitle &&
        profileFresh.open.length === 0 && profileBlocked.length === blockedBefore.length && profileErrors === 0,
      'after the repeats ' + JSON.stringify(onProfile.held) + ', repeats in ' + JSON.stringify(onProfile.repeats) +
        ', after a fresh Enter ' + JSON.stringify(profileShut) + ', after another ' + JSON.stringify(profileFresh.open) +
        ', blocked ' + profileBlocked.length + ', ' + profileErrors + ' error(s); behind ' + JSON.stringify(profileBehind));

    errorsBefore = ctx.session.errors.length;
    await page.focus('#chat-menu');
    const onMenu = await holdEnter(menuOf);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 5000 }).catch(function () {});
    for (let i = 0; i < 3 && await page.locator('.modal-backdrop').count(); i += 1) await page.keyboard.press('Escape');
    const menuErrors = ctx.session.errors.length - errorsBefore;
    t.check('and an Enter held on the conversation\'s ⋯ opens its menu and goes no further: the menu stays up with the focus on its View profile, all four repeats landing there',
      onMenu.pressed.open.length === 1 && onMenu.pressed.open[0] === menuOf &&
        onMenu.held.open.length === 1 && onMenu.held.open[0] === menuOf && onMenu.held.focus === '"View profile" in ' + menuOf &&
        onMenu.repeats.length === 4 && onMenu.repeats.every(function (where) { return where === menuOf; }) && menuErrors === 0,
      'after the repeats ' + JSON.stringify(onMenu.held) + ', repeats in ' + JSON.stringify(onMenu.repeats) + ', ' + menuErrors +
        ' error(s); after the press ' + JSON.stringify(onMenu.pressed.open));

    /* ---- a block accepted with somebody else's conversation open ---- */

    // A report held for the connection offers the block when it comes back,
    // and by then the reader may be in somebody else's conversation, writing
    // in it. Accepting the block closed whichever conversation was open.
    // Measured against the emulators and in demo mode, at both sizes: the
    // other person's conversation closed, `?m=` went and the reply typed in it
    // was gone, and both dialogs had said the block removes "this
    // conversation", the one on screen. Here the report is held at the facade,
    // as above, and let go with the other conversation open and a reply in its
    // box, and the offer and its confirmation are both accepted. In a session
    // of its own, because it blocks one of the two seeded matches, and the
    // branch below needs both.
    const REPLY = 'Typed for somebody else, and not sent yet.';
    const elsewhere = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = {};
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        // Each row's match, name and person, the first to report and the
        // second to write in.
        const rows = await p.evaluate(function () {
          window.__zcHeld = [];
          window.ZC.store.reportUser = function () {
            return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
          };
          return window.ZC.store.getMatches(window.ZC.auth.current.uid).then(function (list) {
            return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
              const match = list.filter(function (item) { return item.matchId === row.dataset.matchId; })[0];
              return {
                id: row.dataset.matchId,
                uid: match ? match.otherUid : null,
                name: row.querySelector('.match-row-name').textContent.trim()
              };
            });
          });
        });
        seen.reported = rows[0];
        seen.kept = rows[1];
        const open = async function (row) {
          if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
          await p.locator('#match-list .match-row[data-match-id="' + row.id + '"]').click();
          await p.waitForFunction(function (id) {
            return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === id;
          }, row.id);
        };
        await open(seen.reported);
        await p.click('#chat-menu');
        await h.clickModalAction(p, 'Report');
        await p.waitForSelector('.modal-backdrop select.select');
        await p.selectOption('.modal-backdrop select.select', { index: 1 });
        await h.clickModalAction(p, 'Send report');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        await open(seen.kept);
        await p.fill('#chat-input', REPLY);
        await p.evaluate(function () {
          window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
        });
        seen.offer = await confirmBlock(p, h, 'Also block ' + seen.reported.name);
        seen.confirmation = await confirmBlock(p, h, 'Blocking ' + seen.reported.name);
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        // The toast that says the unmatch and the block both went through, as
        // the branch below waits for it.
        seen.settled = await p.waitForFunction(function () {
          const host = document.querySelector('.toast-host');
          return !!host && /is blocked and the match is gone/.test(host.textContent);
        }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
        seen.after = await p.evaluate(function () {
          const active = document.activeElement;
          return {
            open: !document.getElementById('chat').classList.contains('hidden'),
            m: window.ZC.util.qs('m'),
            box: document.getElementById('chat-input').value,
            send: !document.getElementById('chat-send').disabled,
            focus: active ? active.tagName + (active.id ? '#' + active.id : '') : null,
            rows: Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
              return row.dataset.matchId;
            })
          };
        });
        seen.stored = await p.evaluate(function () {
          const uid = window.ZC.auth.current.uid;
          return Promise.all([window.ZC.store.getUser(uid), window.ZC.store.getMatches(uid)]).then(function (out) {
            return {
              blocked: (out[0] && out[0].blocked) || [],
              matched: out[1].map(function (match) { return match.otherUid; })
            };
          });
        });
      } catch (err) {
        // Said by the check below, so the branch after it still runs.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return { seen: seen, errors: s.errors.slice() };
    })();
    const away = elsewhere.seen;
    const left = away.after || {};
    const kept = away.kept || {};
    const reported = away.reported || {};
    // What a dialog called the conversation that goes.
    const called = function (said) {
      if (typeof said !== 'string') return String(said);
      if (said.indexOf('this conversation') !== -1) return 'this conversation';
      if (said.indexOf('your conversation with them') !== -1) return 'your conversation with them';
      return JSON.stringify(said);
    };
    t.check('a block accepted from a report that settles while somebody else\'s conversation is open ends only that match: both dialogs call it your conversation with them, and the open conversation stays, with its reply in the box',
      !away.error && elsewhere.errors.length === 0 && away.settled &&
        called(away.offer) === 'your conversation with them' &&
        called(away.confirmation) === 'your conversation with them' &&
        left.open === true && left.m === kept.id && left.box === REPLY && left.send === true &&
        left.focus === 'TEXTAREA#chat-input' &&
        JSON.stringify(left.rows) === JSON.stringify([kept.id]) &&
        !!away.stored && away.stored.blocked.indexOf(reported.uid) !== -1 &&
        JSON.stringify(away.stored.matched) === JSON.stringify([kept.uid]),
      (away.error ? away.error + '; ' : '') +
        (elsewhere.errors.length ? elsewhere.errors.length + ' error(s); ' : '') +
        'dialogs: ' + called(away.offer) + ' / ' + called(away.confirmation) + '; after: ' +
        JSON.stringify({ open: left.open, m: left.m, box: left.box === REPLY ? 'the reply' : left.box,
          send: left.send, focus: left.focus, rows: left.rows }) +
        '; stored: ' + JSON.stringify(away.stored || null) + '; settled: ' + away.settled +
        (elsewhere.errors.length ? ' | ' + elsewhere.errors[0] : ''));

    /* ---- an Enter held on those dialogs goes no further ---- */

    // A dialog gives the focus back to what had it as it opened, and the offer
    // opens while the reader may be writing in the conversation that stays, so
    // the repeats of an Enter held on the offer or on its confirmation went on
    // to whatever that was once the dialog had closed. Measured at both sizes,
    // with the block kept to the reported match as above: an Enter held on the
    // confirmation's "Block and unmatch" blocked the reported person, and its
    // repeats sent the reply in the conversation that stayed, from the box and
    // from Send, in demo mode and, from the box, against the emulators. Held on
    // the offer, which opens on Cancel, it turned the block down and its
    // repeats sent the reply, from the box and from Send; from Back, on a
    // phone, they closed the conversation and emptied its box. Held as
    // 12-accessibility holds it: the first press is let be answered, as the
    // operating system waits before it repeats, and five repeats follow it.
    // Sends are counted at the facade, as 03 counts unmatches, and a listener
    // on the window, which hears each key before the page does, counts the
    // repeats the page saw and where each landed, so that a Playwright that
    // stopped sending them could not pass this by sending none. In a session
    // of its own, since its last round blocks one of the two seeded matches:
    // the offer is turned down with the focus on each place in turn, and then
    // the block is accepted with the focus in the box.
    const HELD = 'Typed for somebody else, and still being thought about.';
    const twoFrames = function () {
      return new Promise(function (resolve) {
        requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(); }); });
      });
    };
    const holding = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = { rounds: [] };
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        const rows = await p.evaluate(function () {
          const store = window.ZC.store;
          const send = store.sendMessage;
          window.__zcHeld = [];
          window.__zcSends = 0;
          window.__zcRepeats = [];
          store.reportUser = function () {
            return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
          };
          store.sendMessage = function () {
            window.__zcSends += 1;
            return send.apply(store, arguments);
          };
          // Where each repeat landed, seen before anything on the page acts on it.
          window.addEventListener('keydown', function (event) {
            if (event.repeat) window.__zcRepeats.push(event.target.id || event.target.tagName);
          }, true);
          return store.getMatches(window.ZC.auth.current.uid).then(function (list) {
            return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
              const match = list.filter(function (item) { return item.matchId === row.dataset.matchId; })[0];
              return {
                id: row.dataset.matchId,
                uid: match ? match.otherUid : null,
                name: row.querySelector('.match-row-name').textContent.trim()
              };
            });
          });
        });
        seen.reported = rows[0];
        seen.kept = rows[1];
        const open = async function (row) {
          if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
          await p.locator('#match-list .match-row[data-match-id="' + row.id + '"]').click();
          await p.waitForFunction(function (id) {
            return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === id;
          }, row.id);
        };
        const dialogSays = function (text) {
          return p.waitForFunction(function (needle) {
            const body = document.querySelector('.modal-backdrop .modal-body');
            return !!body && body.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(needle) !== -1;
          }, text);
        };
        const stored = function () {
          return p.evaluate(function () {
            const uid = window.ZC.auth.current.uid;
            return Promise.all([window.ZC.store.getUser(uid), window.ZC.store.getMatches(uid)]).then(function (out) {
              return {
                blocked: (out[0] && out[0].blocked) || [],
                matched: out[1].map(function (match) { return match.otherUid; })
              };
            });
          });
        };
        // Back shows only below the two-pane width.
        const plan = [{ answer: 'offer', place: 'chat-input' }, { answer: 'offer', place: 'chat-send' }]
          .concat(ctx.viewport.key === 'mobile' ? [{ answer: 'offer', place: 'chat-back' }] : [])
          .concat([{ answer: 'confirmation', place: 'chat-input' }]);
        for (const round of plan) {
          seen.rounds.push(round);
          const errorsBefore = s.errors.length;
          if (round.answer === 'confirmation') seen.declined = await stored();
          await open(seen.reported);
          await p.click('#chat-menu');
          await h.clickModalAction(p, 'Report');
          await p.waitForSelector('.modal-backdrop select.select');
          await p.selectOption('.modal-backdrop select.select', { index: 1 });
          await h.clickModalAction(p, 'Send report');
          await p.waitForSelector('.modal-backdrop', { state: 'detached' });
          await open(seen.kept);
          await p.fill('#chat-input', HELD);
          await p.focus('#' + round.place);
          await p.evaluate(function () {
            window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
          });
          if (round.answer === 'confirmation') {
            await confirmBlock(p, h, 'Also block ' + seen.reported.name);
            await dialogSays('Blocking ' + seen.reported.name);
            await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).focus();
          } else {
            await dialogSays('Also block ' + seen.reported.name);
          }
          round.pressed = await p.evaluate(function () {
            const active = document.activeElement;
            return active ? active.textContent.trim() : null;
          });
          await p.evaluate(function () {
            window.__zcSends = 0;
            window.__zcRepeats = [];
          });
          await p.keyboard.down('Enter');
          // The first press is answered once its dialog has gone, and, when it
          // accepts the block, once the toast says the block went through.
          round.answered = await p.waitForFunction(function (blocking) {
            if (document.querySelector('.modal-backdrop')) return false;
            const host = document.querySelector('.toast-host');
            return !blocking || (!!host && /is blocked and the match is gone/.test(host.textContent));
          }, round.answer === 'confirmation', { timeout: 10000 }).then(function () { return true; }, function () { return false; });
          await p.evaluate(twoFrames);
          for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter');
          await p.keyboard.up('Enter');
          await p.evaluate(twoFrames);
          round.after = await p.evaluate(function () {
            const active = document.activeElement;
            return {
              open: !document.getElementById('chat').classList.contains('hidden'),
              m: window.ZC.util.qs('m'),
              box: document.getElementById('chat-input').value,
              focus: active ? active.id || active.tagName : null,
              dialog: !!document.querySelector('.modal-backdrop'),
              sends: window.__zcSends,
              repeats: window.__zcRepeats.slice()
            };
          });
          round.errors = s.errors.length - errorsBefore;
          // Whatever a round left open is closed, so it is not the cause of the next.
          for (let i = 0; i < 3 && await p.locator('.modal-backdrop').count(); i += 1) await p.keyboard.press('Escape');
        }
        seen.stored = await stored();
      } catch (err) {
        // Said by the checks below, so the branch after them still runs.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return seen;
    })();
    const heldKept = holding.kept || {};
    const heldReported = holding.reported || {};
    // A round went no further when its first press was answered and then the
    // reply was still in the open conversation's box, nothing had been sent,
    // no dialog was up, the focus was where the dialog had given it back, and
    // all five repeats had landed there.
    const noFurther = function (round) {
      const after = round.after || {};
      return round.answered === true && round.errors === 0 && after.dialog === false &&
        after.open === true && after.m === heldKept.id && after.box === HELD && after.sends === 0 &&
        after.focus === round.place && Array.isArray(after.repeats) && after.repeats.length === 5 &&
        after.repeats.every(function (place) { return place === round.place; });
    };
    // A round in a few words, short enough for the runner's line, with the
    // repeats as runs of where they landed.
    const told = function (round) {
      const after = round.after || {};
      const runs = (after.repeats || []).reduce(function (acc, place) {
        const last = acc[acc.length - 1];
        if (last && last.place === place) last.n += 1;
        else acc.push({ place: place, n: 1 });
        return acc;
      }, []).map(function (run) { return run.place + ' x' + run.n; }).join(', ');
      return round.place + ': ' + [
        'pressed ' + round.pressed,
        round.answered ? 'answered' : 'not answered',
        after.dialog ? 'a dialog up' : 'no dialog',
        after.open ? (after.m === heldKept.id ? 'still open' : 'open on ' + after.m) : 'closed',
        after.box === HELD ? 'the reply in the box' : 'box ' + JSON.stringify(after.box),
        after.sends + ' sent',
        'focus ' + after.focus,
        'repeats ' + (runs || 'none')
      ].join(', ') + (round.errors ? ', ' + round.errors + ' error(s)' : '');
    };
    const heldRounds = holding.rounds || [];
    const turnedDown = heldRounds.filter(function (round) { return round.answer === 'offer'; });
    const places = ['chat-input', 'chat-send'].concat(ctx.viewport.key === 'mobile' ? ['chat-back'] : []);
    const declinedHere = function (round, i) {
      return round.place === places[i] && round.pressed === 'Cancel' && noFurther(round);
    };
    const declined = holding.declined || null;
    // A round that went further leads the line, so the runner's cut keeps it.
    t.check('an Enter held on the offer to block, which opens on Cancel, turns it down and goes no further: the reply stays in the open conversation\'s box, unsent, with the focus handed back to the box, to Send or, on a phone, to Back',
      !holding.error && turnedDown.length === places.length && turnedDown.every(declinedHere) &&
        !!declined && declined.blocked.indexOf(heldReported.uid) === -1 && declined.matched.length === 2,
      (holding.error ? holding.error + '; ' : '') +
        turnedDown.filter(function (round, i) { return !declinedHere(round, i); }).map(told).concat(
          ['no further: ' + (turnedDown.filter(declinedHere).map(function (round) { return round.place; }).join(', ') || 'none')]
        ).join(' | ') + '; stored after: ' + JSON.stringify(declined));
    const accepted = heldRounds.filter(function (round) { return round.answer === 'confirmation'; })[0] || null;
    const blockedThen = holding.stored || null;
    t.check('an Enter held on the confirmation\'s Block and unmatch blocks the reported person and goes no further: the conversation that stays keeps its reply in the box, unsent',
      !holding.error && !!accepted && accepted.pressed === 'Block and unmatch' && noFurther(accepted) &&
        !!blockedThen && blockedThen.blocked.indexOf(heldReported.uid) !== -1 &&
        JSON.stringify(blockedThen.matched) === JSON.stringify([heldKept.uid]),
      (holding.error ? holding.error + '; ' : '') + (accepted ? told(accepted) : 'not reached') +
        '; stored: ' + JSON.stringify(blockedThen));

    /* ---- the same, with the focus handed back to an opener ---- */

    // The conversation that stays may be one nobody has written in yet, which
    // shows its openers, and a press on an opener puts it in the box over
    // whatever is there. The dialog gives the focus back to an opener as it
    // does to the box. Measured with the focus on the first opener of the
    // seeded conversation that is still empty, a reply in its box and the
    // other conversation reported, at both sizes: an Enter held on the offer
    // or on the confirmation's "Block and unmatch" answered it, and its first
    // repeat pressed the opener, which took the reply's place in the box, in
    // demo mode and, on the confirmation, against the emulators. The four
    // repeats after it landed in the box, which sends on no repeat; before
    // the box took one press, they sent the opener. Held as above, in a
    // session of its own, since its last round blocks the conversation with
    // history: the offer is turned down, and then the block is accepted, each
    // with the focus on that opener. A repeat is recorded by its target's id
    // or, with none, its class, so one that lands on an opener reads
    // "icebreaker".
    const openerHold = await (async function () {
      const s = await h.openSession(page.context().browser(), ctx.viewport);
      const p = s.page;
      const seen = { rounds: [] };
      try {
        await h.signIn(p, ctx.base);
        await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#match-list .match-row');
        const rows = await p.evaluate(function () {
          const store = window.ZC.store;
          const send = store.sendMessage;
          window.__zcHeld = [];
          window.__zcSends = 0;
          window.__zcRepeats = [];
          store.reportUser = function () {
            return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
          };
          store.sendMessage = function () {
            window.__zcSends += 1;
            return send.apply(store, arguments);
          };
          window.addEventListener('keydown', function (event) {
            const node = event.target;
            if (event.repeat) window.__zcRepeats.push(node.id || node.className || node.tagName);
          }, true);
          return store.getMatches(window.ZC.auth.current.uid).then(function (list) {
            return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
              const match = list.filter(function (item) { return item.matchId === row.dataset.matchId; })[0];
              return {
                id: row.dataset.matchId,
                uid: match ? match.otherUid : null,
                name: row.querySelector('.match-row-name').textContent.trim()
              };
            });
          });
        });
        // The seed leaves its match with Sam empty, so that its openers show on
        // first run, and gives the one with Devin its history.
        const withUid = function (uid) {
          return rows.filter(function (row) { return row.uid === uid; })[0] || null;
        };
        seen.kept = withUid('sam-whitfield');
        seen.reported = withUid('devin-alvarez');
        if (!seen.kept || !seen.reported) throw new Error('the two seeded matches are not both listed: ' + JSON.stringify(rows));
        const open = async function (row) {
          if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
          await p.locator('#match-list .match-row[data-match-id="' + row.id + '"]').click();
          await p.waitForFunction(function (id) {
            return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === id;
          }, row.id);
        };
        const dialogSays = function (text) {
          return p.waitForFunction(function (needle) {
            const body = document.querySelector('.modal-backdrop .modal-body');
            return !!body && body.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(needle) !== -1;
          }, text);
        };
        const stored = function () {
          return p.evaluate(function () {
            const uid = window.ZC.auth.current.uid;
            return Promise.all([window.ZC.store.getUser(uid), window.ZC.store.getMatches(uid)]).then(function (out) {
              return {
                blocked: (out[0] && out[0].blocked) || [],
                matched: out[1].map(function (match) { return match.otherUid; })
              };
            });
          });
        };
        for (const answer of ['offer', 'confirmation']) {
          const round = { answer: answer };
          seen.rounds.push(round);
          const errorsBefore = s.errors.length;
          if (answer === 'confirmation') seen.declined = await stored();
          await open(seen.reported);
          await p.click('#chat-menu');
          await h.clickModalAction(p, 'Report');
          await p.waitForSelector('.modal-backdrop select.select');
          await p.selectOption('.modal-backdrop select.select', { index: 1 });
          await h.clickModalAction(p, 'Send report');
          await p.waitForSelector('.modal-backdrop', { state: 'detached' });
          await open(seen.kept);
          await p.waitForSelector('#chat-log .icebreaker');
          await p.fill('#chat-input', HELD);
          await p.locator('#chat-log .icebreaker').first().focus();
          // The opener the focus is on, as it reads.
          round.line = await p.evaluate(function () {
            const active = document.activeElement;
            return active && active.className === 'icebreaker' ? active.textContent.trim() : null;
          });
          await p.evaluate(function () {
            window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
          });
          if (answer === 'confirmation') {
            await confirmBlock(p, h, 'Also block ' + seen.reported.name);
            await dialogSays('Blocking ' + seen.reported.name);
            await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).focus();
          } else {
            await dialogSays('Also block ' + seen.reported.name);
          }
          round.pressed = await p.evaluate(function () {
            const active = document.activeElement;
            return active ? active.textContent.trim() : null;
          });
          await p.evaluate(function () {
            window.__zcSends = 0;
            window.__zcRepeats = [];
          });
          await p.keyboard.down('Enter');
          // Answered as above: its dialog gone and, when it accepts the block,
          // the toast that says the block went through.
          round.answered = await p.waitForFunction(function (blocking) {
            if (document.querySelector('.modal-backdrop')) return false;
            const host = document.querySelector('.toast-host');
            return !blocking || (!!host && /is blocked and the match is gone/.test(host.textContent));
          }, answer === 'confirmation', { timeout: 10000 }).then(function () { return true; }, function () { return false; });
          await p.evaluate(twoFrames);
          for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter');
          await p.keyboard.up('Enter');
          await p.evaluate(twoFrames);
          round.after = await p.evaluate(function () {
            const active = document.activeElement;
            return {
              open: !document.getElementById('chat').classList.contains('hidden'),
              m: window.ZC.util.qs('m'),
              box: document.getElementById('chat-input').value,
              focus: active ? active.id || active.className || active.tagName : null,
              focusReads: active ? active.textContent.trim() : null,
              dialog: !!document.querySelector('.modal-backdrop'),
              sends: window.__zcSends,
              repeats: window.__zcRepeats.slice()
            };
          });
          round.errors = s.errors.length - errorsBefore;
          // Whatever a round left open is closed, so it is not the cause of the next.
          for (let i = 0; i < 3 && await p.locator('.modal-backdrop').count(); i += 1) await p.keyboard.press('Escape');
        }
        seen.stored = await stored();
        // Last, a fresh Enter on the first opener, pressed and let go, which
        // has to do what a press does: put the opener in the box over the
        // reply, with the focus in the box, sending nothing. The rounds above
        // hold only that the repeats are swallowed, and a guard that swallowed
        // every Enter on an opener passed them, leaving the box as it was.
        try {
          await p.locator('#chat-log .icebreaker').first().focus();
          const fresh = {};
          fresh.line = await p.evaluate(function () {
            const active = document.activeElement;
            return active && active.className === 'icebreaker' ? active.textContent.trim() : null;
          });
          const errorsBefore = s.errors.length;
          await p.evaluate(function () {
            window.__zcSends = 0;
            window.__zcRepeats = [];
          });
          await p.keyboard.press('Enter');
          await p.evaluate(twoFrames);
          fresh.after = await p.evaluate(function () {
            const active = document.activeElement;
            return {
              box: document.getElementById('chat-input').value,
              focus: active ? active.id || active.className || active.tagName : null,
              sends: window.__zcSends,
              repeats: window.__zcRepeats.slice()
            };
          });
          fresh.errors = s.errors.length - errorsBefore;
          seen.fresh = fresh;
        } catch (err) {
          // Its own check says so, and the one above is left to its rounds.
          seen.freshError = String((err && err.message) || err).split('\n')[0];
        }
      } catch (err) {
        // Said by the check below, so the branch after it still runs.
        seen.error = String((err && err.message) || err).split('\n')[0];
      } finally {
        await s.context.close();
      }
      return seen;
    })();
    const openerKept = openerHold.kept || {};
    const openerReported = openerHold.reported || {};
    const openerRounds = openerHold.rounds || [];
    // A round went no further when it was answered on the button it was held
    // on, and then the reply was still in the box of the conversation that
    // stays, nothing had been sent, no dialog was up, the focus was on the
    // opener it was given back to and all five repeats had landed there.
    const openerKeeps = function (round) {
      const after = round.after || {};
      return typeof round.line === 'string' && round.line.length > 0 &&
        round.pressed === (round.answer === 'offer' ? 'Cancel' : 'Block and unmatch') &&
        round.answered === true && round.errors === 0 && after.dialog === false &&
        after.open === true && after.m === openerKept.id && after.box === HELD && after.sends === 0 &&
        after.focus === 'icebreaker' && after.focusReads === round.line &&
        Array.isArray(after.repeats) && after.repeats.length === 5 &&
        after.repeats.every(function (place) { return place === 'icebreaker'; });
    };
    // A round in a few words, as `told` says one, with the box named by what
    // is in it.
    const openerTold = function (round) {
      const after = round.after || {};
      const runs = (after.repeats || []).reduce(function (acc, place) {
        const last = acc[acc.length - 1];
        if (last && last.place === place) last.n += 1;
        else acc.push({ place: place, n: 1 });
        return acc;
      }, []).map(function (run) { return run.place + ' x' + run.n; }).join(', ');
      const box = after.box === HELD ? 'the reply in the box'
        : (after.box && after.box === round.line ? 'the opener in the box' : 'box ' + JSON.stringify(after.box));
      return round.answer + ': ' + [
        'pressed ' + round.pressed,
        round.answered ? 'answered' : 'not answered',
        after.dialog ? 'a dialog up' : 'no dialog',
        after.open ? (after.m === openerKept.id ? 'still open' : 'open on ' + after.m) : 'closed',
        box,
        after.sends + ' sent',
        'focus ' + after.focus,
        'repeats ' + (runs || 'none')
      ].join(', ') + (round.line ? '' : ', no opener focused') + (round.errors ? ', ' + round.errors + ' error(s)' : '');
    };
    const openerDeclined = openerHold.declined || null;
    const openerBlocked = openerHold.stored || null;
    // A round that went further leads the line, so the runner's cut keeps it.
    t.check('an Enter held on either dialog, with the focus handed back to an opener in a conversation nobody has written in yet, goes no further: turned down or accepted, the reply stays in the box, unsent, with the focus on the opener',
      !openerHold.error && openerRounds.length === 2 &&
        openerRounds[0].answer === 'offer' && openerRounds[1].answer === 'confirmation' &&
        openerRounds.every(openerKeeps) &&
        !!openerDeclined && openerDeclined.blocked.indexOf(openerReported.uid) === -1 && openerDeclined.matched.length === 2 &&
        !!openerBlocked && openerBlocked.blocked.indexOf(openerReported.uid) !== -1 &&
        JSON.stringify(openerBlocked.matched) === JSON.stringify([openerKept.uid]),
      (openerHold.error ? openerHold.error + '; ' : '') +
        openerRounds.filter(function (round) { return !openerKeeps(round); }).map(openerTold).concat(
          ['no further: ' + (openerRounds.filter(openerKeeps).map(function (round) { return round.answer; }).join(', ') || 'none')]
        ).join(' | ') + '; stored: ' + JSON.stringify(openerDeclined) + ', then ' + JSON.stringify(openerBlocked));
    const freshOpener = openerHold.fresh || {};
    const freshOpened = freshOpener.after || {};
    const freshBox = freshOpened.box === HELD ? 'the reply in the box'
      : (freshOpened.box && freshOpened.box === freshOpener.line ? 'the opener in the box' : 'box ' + JSON.stringify(freshOpened.box));
    t.check('and a fresh Enter on the opener afterwards puts it in the box, with the focus in the box, and sends nothing',
      !openerHold.error && !openerHold.freshError &&
        typeof freshOpener.line === 'string' && freshOpener.line.length > 0 && freshOpened.box === freshOpener.line &&
        freshOpened.focus === 'chat-input' && freshOpened.sends === 0 &&
        Array.isArray(freshOpened.repeats) && freshOpened.repeats.length === 0 && freshOpener.errors === 0,
      (openerHold.error || openerHold.freshError ? (openerHold.error || openerHold.freshError) + '; ' : '') +
        (freshOpener.line ? '' : 'no opener focused; ') +
        [freshBox, freshOpened.sends + ' sent', 'focus ' + freshOpened.focus,
          (freshOpened.repeats || []).length + ' repeat(s)'].join(', ') +
        (freshOpener.errors ? ', ' + freshOpener.errors + ' error(s)' : ''));

    /* ---- and with the focus handed back to the header's Sign out ---- */

    // A held report's offer opens wherever the focus is, and the dialog gives
    // it back there, the header's Sign out included. Measured at 1280x800 with
    // the focus on the header's Sign out as the offer opened, and a reply in
    // the box of the conversation that stays: an Enter held on the offer, or
    // on the confirmation's "Block and unmatch", answered it, and its first
    // repeat pressed Sign out, which signed the reader out and left for the
    // landing page, and the reply went with the page. The header's links,
    // Sign out among them, are hidden on a phone, so this is held at 1280x800
    // only. Held as above, in a session of its own, since its last round
    // blocks one of the two seeded matches: the offer is turned down, and then
    // the block is accepted, each with the focus on Sign out. Sign-outs are
    // counted at the facade and held there, so that a sign-out asked for
    // leaves the page where this can read it.
    if (ctx.viewport.key === 'desktop') {
      const signOutHold = await (async function () {
        const s = await h.openSession(page.context().browser(), ctx.viewport);
        const p = s.page;
        const seen = { rounds: [] };
        try {
          await h.signIn(p, ctx.base);
          await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
          await p.waitForSelector('#match-list .match-row');
          const rows = await p.evaluate(function () {
            const store = window.ZC.store;
            const auth = window.ZC.auth;
            const send = store.sendMessage;
            window.__zcHeld = [];
            window.__zcSends = 0;
            window.__zcSignOuts = 0;
            window.__zcRepeats = [];
            store.reportUser = function () {
              return new Promise(function (resolve) { window.__zcHeld.push(resolve); });
            };
            store.sendMessage = function () {
              window.__zcSends += 1;
              return send.apply(store, arguments);
            };
            auth.signOut = function () {
              window.__zcSignOuts += 1;
              return new Promise(function () {});
            };
            window.addEventListener('keydown', function (event) {
              const node = event.target;
              if (!event.repeat) return;
              window.__zcRepeats.push(node.closest && node.closest('[data-signout]') ? 'sign-out' : node.id || node.className || node.tagName);
            }, true);
            return store.getMatches(auth.current.uid).then(function (list) {
              return Array.prototype.map.call(document.querySelectorAll('#match-list .match-row'), function (row) {
                const match = list.filter(function (item) { return item.matchId === row.dataset.matchId; })[0];
                return {
                  id: row.dataset.matchId,
                  uid: match ? match.otherUid : null,
                  name: row.querySelector('.match-row-name').textContent.trim()
                };
              });
            });
          });
          const withUid = function (uid) {
            return rows.filter(function (row) { return row.uid === uid; })[0] || null;
          };
          seen.kept = withUid('devin-alvarez');
          seen.reported = withUid('sam-whitfield');
          if (!seen.kept || !seen.reported) throw new Error('the two seeded matches are not both listed: ' + JSON.stringify(rows));
          const open = async function (row) {
            await p.locator('#match-list .match-row[data-match-id="' + row.id + '"]').click();
            await p.waitForFunction(function (id) {
              return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === id;
            }, row.id);
          };
          const dialogSays = function (text) {
            return p.waitForFunction(function (needle) {
              const body = document.querySelector('.modal-backdrop .modal-body');
              return !!body && body.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(needle) !== -1;
            }, text);
          };
          const stored = function () {
            return p.evaluate(function () {
              const uid = window.ZC.auth.current.uid;
              return Promise.all([window.ZC.store.getUser(uid), window.ZC.store.getMatches(uid)]).then(function (out) {
                return {
                  blocked: (out[0] && out[0].blocked) || [],
                  matched: out[1].map(function (match) { return match.otherUid; })
                };
              });
            });
          };
          for (const answer of ['offer', 'confirmation']) {
            const round = { answer: answer };
            seen.rounds.push(round);
            const errorsBefore = s.errors.length;
            if (answer === 'confirmation') seen.declined = await stored();
            await open(seen.reported);
            await p.click('#chat-menu');
            await h.clickModalAction(p, 'Report');
            await p.waitForSelector('.modal-backdrop select.select');
            await p.selectOption('.modal-backdrop select.select', { index: 1 });
            await h.clickModalAction(p, 'Send report');
            await p.waitForSelector('.modal-backdrop', { state: 'detached' });
            await open(seen.kept);
            await p.fill('#chat-input', HELD);
            await p.locator('[data-zc-nav] [data-signout]').focus();
            await p.evaluate(function () {
              window.__zcHeld.splice(0).forEach(function (resolve) { resolve({ duplicate: false }); });
            });
            if (answer === 'confirmation') {
              await confirmBlock(p, h, 'Also block ' + seen.reported.name);
              await dialogSays('Blocking ' + seen.reported.name);
              await p.locator('.modal-backdrop .modal-foot button', { hasText: /^Block and unmatch$/ }).focus();
            } else {
              await dialogSays('Also block ' + seen.reported.name);
            }
            round.pressed = await p.evaluate(function () {
              const active = document.activeElement;
              return active ? active.textContent.trim() : null;
            });
            await p.evaluate(function () {
              window.__zcSends = 0;
              window.__zcSignOuts = 0;
              window.__zcRepeats = [];
            });
            await p.keyboard.down('Enter');
            round.answered = await p.waitForFunction(function (blocking) {
              if (document.querySelector('.modal-backdrop')) return false;
              const host = document.querySelector('.toast-host');
              return !blocking || (!!host && /is blocked and the match is gone/.test(host.textContent));
            }, answer === 'confirmation', { timeout: 10000 }).then(function () { return true; }, function () { return false; });
            await p.evaluate(twoFrames);
            for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter');
            await p.keyboard.up('Enter');
            await p.evaluate(twoFrames);
            round.after = await p.evaluate(function () {
              const active = document.activeElement;
              return {
                signedIn: !!window.ZC.auth.current,
                signOuts: window.__zcSignOuts,
                open: !document.getElementById('chat').classList.contains('hidden'),
                m: window.ZC.util.qs('m'),
                box: document.getElementById('chat-input').value,
                focus: active ? (active.closest('[data-signout]') ? 'sign-out' : active.id || active.className || active.tagName) : null,
                dialog: !!document.querySelector('.modal-backdrop'),
                sends: window.__zcSends,
                repeats: window.__zcRepeats.slice()
              };
            });
            round.errors = s.errors.length - errorsBefore;
            for (let i = 0; i < 3 && await p.locator('.modal-backdrop').count(); i += 1) await p.keyboard.press('Escape');
          }
          seen.stored = await stored();
          // Last, a fresh Enter on the header's Sign out, pressed and let go,
          // which has to do what a press does: ask to sign out, once. The
          // rounds above hold only that the repeats are swallowed, and a guard
          // that swallowed every Enter on Sign out passed them, never signing
          // out. The sign-out is held at the facade, so the page stays.
          try {
            await p.locator('[data-zc-nav] [data-signout]').focus();
            const fresh = {};
            fresh.focused = await p.evaluate(function () {
              const active = document.activeElement;
              return !!active && !!active.closest('[data-zc-nav]') && !!active.closest('[data-signout]');
            });
            const errorsBefore = s.errors.length;
            await p.evaluate(function () {
              window.__zcSignOuts = 0;
              window.__zcRepeats = [];
            });
            await p.keyboard.press('Enter');
            fresh.asked = await p.waitForFunction(function () { return window.__zcSignOuts > 0; }, null, { timeout: 5000 })
              .then(function () { return true; }, function () { return false; });
            await p.evaluate(twoFrames);
            fresh.after = await p.evaluate(function () {
              return { signOuts: window.__zcSignOuts, repeats: window.__zcRepeats.slice() };
            });
            fresh.errors = s.errors.length - errorsBefore;
            seen.fresh = fresh;
          } catch (err) {
            // Its own check says so, and the one above is left to its rounds.
            seen.freshError = String((err && err.message) || err).split('\n')[0];
          }
        } catch (err) {
          // Said by the check below, so the branch after it still runs.
          seen.error = String((err && err.message) || err).split('\n')[0];
        } finally {
          await s.context.close();
        }
        return seen;
      })();
      const signOutKept = signOutHold.kept || {};
      const signOutReported = signOutHold.reported || {};
      const signOutRounds = signOutHold.rounds || [];
      // A round went no further when it was answered on the button it was
      // held on, and then nobody had asked to sign out, the reader was still
      // signed in, the reply was still in the box of the conversation that
      // stays, nothing had been sent, no dialog was up, the focus was on Sign
      // out and all five repeats had landed there.
      const signOutKeeps = function (round) {
        const after = round.after || {};
        return round.pressed === (round.answer === 'offer' ? 'Cancel' : 'Block and unmatch') &&
          round.answered === true && round.errors === 0 && after.dialog === false &&
          after.signOuts === 0 && after.signedIn === true &&
          after.open === true && after.m === signOutKept.id && after.box === HELD && after.sends === 0 &&
          after.focus === 'sign-out' && Array.isArray(after.repeats) && after.repeats.length === 5 &&
          after.repeats.every(function (place) { return place === 'sign-out'; });
      };
      const signOutTold = function (round) {
        const after = round.after || {};
        const runs = (after.repeats || []).reduce(function (acc, place) {
          const last = acc[acc.length - 1];
          if (last && last.place === place) last.n += 1;
          else acc.push({ place: place, n: 1 });
          return acc;
        }, []).map(function (run) { return run.place + ' x' + run.n; }).join(', ');
        return round.answer + ': ' + [
          'pressed ' + round.pressed,
          round.answered ? 'answered' : 'not answered',
          after.signOuts + ' sign-out(s) asked',
          after.signedIn ? 'signed in' : 'signed out',
          after.dialog ? 'a dialog up' : 'no dialog',
          after.open ? (after.m === signOutKept.id ? 'still open' : 'open on ' + after.m) : 'closed',
          after.box === HELD ? 'the reply in the box' : 'box ' + JSON.stringify(after.box),
          after.sends + ' sent',
          'focus ' + after.focus,
          'repeats ' + (runs || 'none')
        ].join(', ') + (round.errors ? ', ' + round.errors + ' error(s)' : '');
      };
      const signOutDeclined = signOutHold.declined || null;
      const signOutBlocked = signOutHold.stored || null;
      // A round that went further leads the line, so the runner's cut keeps it.
      t.check('an Enter held on either dialog, with the focus handed back to the header\'s Sign out, goes no further: turned down or accepted, the reader stays signed in, with the reply in the box, unsent',
        !signOutHold.error && signOutRounds.length === 2 &&
          signOutRounds[0].answer === 'offer' && signOutRounds[1].answer === 'confirmation' &&
          signOutRounds.every(signOutKeeps) &&
          !!signOutDeclined && signOutDeclined.blocked.indexOf(signOutReported.uid) === -1 && signOutDeclined.matched.length === 2 &&
          !!signOutBlocked && signOutBlocked.blocked.indexOf(signOutReported.uid) !== -1 &&
          JSON.stringify(signOutBlocked.matched) === JSON.stringify([signOutKept.uid]),
        (signOutHold.error ? signOutHold.error + '; ' : '') +
          signOutRounds.filter(function (round) { return !signOutKeeps(round); }).map(signOutTold).concat(
            ['no further: ' + (signOutRounds.filter(signOutKeeps).map(function (round) { return round.answer; }).join(', ') || 'none')]
          ).join(' | ') + '; stored: ' + JSON.stringify(signOutDeclined) + ', then ' + JSON.stringify(signOutBlocked));
      const freshSignOut = signOutHold.fresh || {};
      const freshAsked = freshSignOut.after || {};
      t.check('and a fresh Enter on the header\'s Sign out afterwards asks to sign out, once',
        !signOutHold.error && !signOutHold.freshError && freshSignOut.focused === true && freshSignOut.asked === true &&
          freshAsked.signOuts === 1 && Array.isArray(freshAsked.repeats) && freshAsked.repeats.length === 0 &&
          freshSignOut.errors === 0,
        (signOutHold.error || signOutHold.freshError ? (signOutHold.error || signOutHold.freshError) + '; ' : '') +
          (freshSignOut.focused ? '' : 'Sign out not focused; ') +
          [freshAsked.signOuts + ' sign-out(s) asked', (freshAsked.repeats || []).length + ' repeat(s)'].join(', ') +
          (freshSignOut.errors ? ', ' + freshSignOut.errors + ' error(s)' : ''));
    }

    /* ---- a name written right to left, in the dialogs and the toasts ---- */

    // The dialogs and the toasts of a report, a block and an unmatch took the
    // page's left-to-right for the name they quote. With Devin named "נועה
    // ל.", the conversation's menu and his full card, whose titles are the
    // name alone, "Report נועה ל." and the line under it, the offer to block
    // and its confirmation, the unmatch's confirmation and the toasts that
    // say a report is already filed and a block is made all drew the name's
    // period first, at its right, where its reader starts. So would the two
    // toasts that say a match is gone, "You are no longer matched with …"
    // and the one that adds that the block did not save, and only Sam's
    // English one was read: with the name not set apart in those two alone,
    // this check passed. Two people who liked this account are liked back
    // under the same name; one is unmatched, and the other blocked with the
    // block's own write refused. And the box for a report's detail stayed
    // left-to-right while it held "אני אוהבת jazz וגם קפה!". Each line is
    // read with the name in its place (harness.quotedAsWritten). The box has
    // no text to measure, so its computed direction is read: right-to-left
    // with that sentence in it and left-to-right with English. Sam keeps his
    // English name, and his menu's title, his report's and the toast that
    // says his match is gone are read from the left as written. In a session
    // of its own, because every match ends.
    const RTL_TEXT = 'אני אוהבת jazz וגם קפה!';
    const RTL_NAME = 'נועה ל.';
    const rtlReport = { shown: [] };
    const rtlSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = rtlSession.page;
      await h.signIn(p, ctx.base);
      const ids = await p.evaluate(async function (name) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const list = await store.getMatches(me);
        const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
        await store.updateUser(devin.otherUid, { displayName: name });
        // Two who liked this account, liked back, and given the same name.
        const made = [];
        for (const like of window.ZC.SEED_INBOUND_LIKES.slice(0, 2)) {
          made.push((await store.recordSwipe(me, like.from, 'like')).matchId);
          await store.updateUser(like.from, { displayName: name });
        }
        return {
          devin: devin.matchId,
          sam: sam.matchId,
          samName: (sam.other.displayName || '').trim(),
          unmatched: made[0],
          unsaved: made[1]
        };
      }, RTL_NAME);
      const read = async function (label, drawn) { rtlReport.shown.push({ label: label, drawn: await drawn }); };
      const title = function (label, quote) { return read(label, h.quotedAsWritten(p, '.modal-backdrop .modal-title', quote)); };
      // The dialog's line that quotes the name, read in its place.
      const line = async function (label) {
        await p.evaluate(function (name) {
          const lines = Array.prototype.filter.call(document.querySelectorAll('.modal-backdrop .modal-body p'), function (node) {
            return node.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(name) !== -1;
          });
          if (lines[0]) lines[0].dataset.zcRtl = '1';
        }, RTL_NAME);
        await read(label, h.quotedAsWritten(p, '.modal-backdrop .modal-body p[data-zc-rtl="1"]', RTL_NAME));
      };
      // The toast that says `needle` and has not been read yet: three of them
      // say "no longer matched", and one can still be up when the next comes.
      const toastSaying = async function (label, needle, quote) {
        const tagged = await p.waitForFunction(function (want) {
          return Array.prototype.some.call(document.querySelectorAll('.toast-host .toast'), function (node) {
            if (node.dataset.zcSaid || node.textContent.indexOf(want.needle) === -1) return false;
            node.dataset.zcSaid = want.label;
            return true;
          });
        }, { needle: needle, label: label }, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        await read(label, tagged ? h.quotedAsWritten(p, '.toast-host .toast[data-zc-said="' + label + '"]', quote) : null);
      };
      const boxDirection = function () {
        return p.evaluate(function () {
          return getComputedStyle(document.querySelector('.modal-backdrop textarea.textarea')).direction;
        });
      };
      const open = async function (id) {
        if (await p.locator('#chat-back').isVisible()) await p.click('#chat-back');
        await p.locator('#match-list .match-row[data-match-id="' + id + '"]').click();
        await p.waitForFunction(function (want) {
          return !document.getElementById('chat').classList.contains('hidden') && window.ZC.util.qs('m') === want;
        }, id);
      };
      const menu = async function (action) {
        await p.click('#chat-menu');
        await p.waitForSelector('.modal-backdrop .modal-foot');
        if (action) await h.clickModalAction(p, action);
      };
      const answer = async function (label) {
        await h.clickModalAction(p, label);
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
      };
      // The offer to block, once a report is sent: the dialog whose line asks it.
      const offer = function () {
        return p.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body');
          return !!body && /^Also block /.test(body.textContent.trim());
        });
      };
      // The confirmation a menu's action asks for, once it is the dialog up.
      const confirmation = function (start) {
        return p.waitForFunction(function (want) {
          const heading = document.querySelector('.modal-backdrop .modal-title');
          return !!heading && heading.textContent.replace(/[\u2066-\u2069]/g, '').indexOf(want) === 0;
        }, start);
      };
      // Four of the answers below wait out the half second first
      // (h.waitOutRun), since made at once, as they came, each was the rest of
      // the press that opened its dialog, and let go: at 390x844 the full
      // card's Close, 21px from where View profile was pressed and 310 to
      // 315 ms after it, and at 1280x800 the Cancel of the unmatch's
      // confirmation and the "Block and unmatch" of each block's, 39px from
      // the menu's button that opened it and 325 to 392 ms after it.
      await p.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#match-list .match-row');
      await open(ids.sam);
      await menu();
      await title('English menu', ids.samName);
      await h.clickModalAction(p, 'Report');
      await p.waitForSelector('.modal-backdrop select.select');
      await title('English report', ids.samName);
      await p.fill('.modal-backdrop textarea.textarea', 'Rude, twice.');
      rtlReport.englishBox = await boxDirection();
      await answer('Cancel');
      await open(ids.devin);
      await menu();
      await title('menu', RTL_NAME);
      await h.clickModalAction(p, 'View profile');
      await p.waitForSelector('.modal-backdrop .swipe-card');
      await title('full card', RTL_NAME);
      await h.waitOutRun(p);
      await answer('Close');
      await menu('Report');
      await p.waitForSelector('.modal-backdrop select.select');
      await title('report', RTL_NAME);
      await line('report, its line');
      await p.fill('.modal-backdrop textarea.textarea', RTL_TEXT);
      rtlReport.box = await boxDirection();
      await p.selectOption('.modal-backdrop select.select', { index: 1 });
      await h.clickModalAction(p, 'Send report');
      await offer();
      await title('offer', RTL_NAME);
      await line('offer, its line');
      await answer('Cancel');
      // Again, so the toast says it is already filed, by name.
      await menu('Report');
      await p.waitForSelector('.modal-backdrop select.select');
      await p.selectOption('.modal-backdrop select.select', { index: 1 });
      await h.clickModalAction(p, 'Send report');
      await toastSaying('toast, already filed', 'already reported', RTL_NAME);
      await offer();
      await answer('Cancel');
      await menu('Unmatch');
      await p.waitForSelector('.modal-backdrop .modal-title');
      await title('unmatch', RTL_NAME);
      await line('unmatch, its line');
      await h.waitOutRun(p);
      await answer('Cancel');
      await menu('Block and unmatch');
      await p.waitForSelector('.modal-backdrop .modal-title');
      await title('block', RTL_NAME);
      await line('block, its line');
      await h.waitOutRun(p);
      await h.clickModalAction(p, 'Block and unmatch');
      await toastSaying('toast, blocked', 'is blocked', RTL_NAME);
      await open(ids.unmatched);
      await menu('Unmatch');
      await confirmation('Unmatch ');
      await h.clickModalAction(p, 'Unmatch');
      await toastSaying('toast, unmatched', 'no longer matched', RTL_NAME);
      // The block's own write refused once, as a Firestore write rejects: the
      // unmatch goes first, so the match is gone and the block is not.
      await open(ids.unsaved);
      await p.evaluate(function () {
        const store = window.ZC.store;
        const real = store.updateUser;
        store.updateUser = function (uid, patch) {
          if (!patch || !Array.isArray(patch.blocked)) return real.apply(store, arguments);
          store.updateUser = real;
          return Promise.reject(new Error('Refused by the e2e suite.'));
        };
      });
      await menu('Block and unmatch');
      await confirmation('Block ');
      await h.waitOutRun(p);
      await h.clickModalAction(p, 'Block and unmatch');
      await toastSaying('toast, block not saved', 'did not save', RTL_NAME);
      await open(ids.sam);
      await menu('Unmatch');
      await p.waitForSelector('.modal-backdrop .modal-title');
      await h.clickModalAction(p, 'Unmatch');
      await toastSaying('English toast, unmatched', 'no longer matched', ids.samName);
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      rtlReport.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await rtlSession.context.close();
    }
    // The ones not drawn as written first, with their line read from the left:
    // the runner shows 160 characters.
    const asWritten = function (one) { return !!one.drawn && one.drawn.ok; };
    const rtlShown = rtlReport.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      if (!one.drawn) return one.label + ' not drawn';
      return one.label + (one.drawn.ok ? ' ' : ' NOT ') + JSON.stringify(one.drawn.read) +
        (one.drawn.ok ? '' : ' in ' + JSON.stringify(one.drawn.lines.join(' / ')));
    });
    t.check('a name written right to left is drawn in its own direction in the dialogs and the toasts of a report, a block and an unmatch, and the box for a report\'s detail takes the direction of what is typed in it; an English name reads from the left as written',
      !rtlReport.error && rtlReport.shown.length === 17 && rtlReport.shown.every(asWritten) &&
        rtlReport.box === 'rtl' && rtlReport.englishBox === 'ltr' && rtlSession.errors.length === 0,
      (rtlReport.error ? rtlReport.error + '; ' : '') + (rtlSession.errors.length ? rtlSession.errors[0] + '; ' : '') +
        'the box ' + rtlReport.box + ' with Hebrew, ' + rtlReport.englishBox + ' with English; as their readers read them: ' +
        rtlShown.join(', '));

    /* ---- a name and a detail written right to left, in Settings' list ---- */

    // Settings lists each report with the name of who it is about and the
    // detail written with it, in quotes, and asks before taking one back:
    // "Retract your report about …?". None of them set the name or the detail
    // apart, so with Devin named "נועה ל." the list and the question drew
    // the name's period first, at its right, where its reader starts, and the
    // detail "אני אוהבת jazz וגם קפה!" read from its "!" and its last clause,
    // at 390x844 and at 1280x800. Devin and Sam are reported through the
    // store, Devin with that detail. The names in the list are read on their
    // own (harness.drawnAsWritten), Sam's from the left, so dir="rtl" in place
    // of "auto" fails as well; the detail and the question are read with the
    // quote in its place (harness.quotedAsWritten). In a session of its own,
    // because Devin is renamed.
    const settingsRead = { shown: [] };
    // Devin's name as it is written into the store for the check after these
    // (a name stored with U+000B in it), and as the store keeps it.
    const SEGMENTED_NAME = 'נועה\u000B ל.';
    const SEGMENTED_KEPT = 'נועה  ל.';
    const segmentedRead = { shown: [] };
    const settingsSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = settingsSession.page;
      await h.signIn(p, ctx.base);
      const named = await p.evaluate(async function (want) {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const list = await store.getMatches(me);
        const devin = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        const sam = list.filter(function (m) { return /sam/.test(m.otherUid); })[0];
        await store.updateUser(devin.otherUid, { displayName: want.name });
        await store.reportUser(me, devin.otherUid, 'other', want.text);
        await store.reportUser(me, sam.otherUid, 'other', 'Rude, twice.');
        return { sam: (sam.other.displayName || '').trim(), devin: devin.otherUid };
      }, { name: RTL_NAME, text: RTL_TEXT });
      const samName = named.sam;
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      // Each row by the name it shows.
      await p.waitForFunction(function (names) {
        const rows = document.querySelectorAll('#reports-list li');
        return names.every(function (name, i) {
          return Array.prototype.some.call(rows, function (row) {
            const strong = row.querySelector('strong');
            if (!strong || strong.textContent !== name) return false;
            row.dataset.zcRow = String(i);
            return true;
          });
        });
      }, [RTL_NAME, samName], { timeout: 5000 });
      const read = async function (label, drawn) { settingsRead.shown.push({ label: label, drawn: await drawn }); };
      await read('name', h.drawnAsWritten(p, '#reports-list [data-zc-row="0"] strong', RTL_NAME));
      await read('English name', h.drawnAsWritten(p, '#reports-list [data-zc-row="1"] strong', samName));
      // Where Devin's name is drawn, beside where the line under it starts,
      // for the check of its place below.
      settingsRead.placed = await p.evaluate(function () {
        const row = document.querySelector('#reports-list [data-zc-row="0"]');
        const name = row && row.querySelector('strong');
        const meta = row && row.querySelector('p.field-hint');
        if (!name || !meta) return null;
        const extent = function (node) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          return [box.left, box.right];
        };
        return { name: extent(name), meta: extent(meta)[0] };
      });
      await p.evaluate(function () {
        const detail = Array.prototype.filter.call(document.querySelectorAll('#reports-list [data-zc-row="0"] p'),
          function (node) { return node.textContent.indexOf('“') === 0; })[0];
        if (detail) detail.dataset.zcDetail = '1';
      });
      await read('detail', h.quotedAsWritten(p, '#reports-list [data-zc-detail="1"]', RTL_TEXT));
      await p.locator('#reports-list [data-zc-row="0"] button').click();
      await p.waitForFunction(function () {
        const body = document.querySelector('.modal-backdrop .modal-body');
        return !!body && /^Retract your report about /.test(body.textContent.trim());
      }, null, { timeout: 5000 });
      await read('the question', h.quotedAsWritten(p, '.modal-backdrop .modal-body p', RTL_NAME));
      await h.waitOutRun(p);
      await h.clickModalAction(p, 'Cancel');
      await p.waitForSelector('.modal-backdrop', { state: 'detached' });
      // Then Devin's name is written straight into the demo store with a
      // U+000B in it, past the app's own saves, and the page is loaded again
      // (see the check of it below). Its reads have an error slot of their own.
      try {
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          const users = JSON.parse(localStorage.getItem(store.KEYS.users));
          users[want.uid].displayName = want.name;
          localStorage.setItem(store.KEYS.users, JSON.stringify(users));
        }, { uid: named.devin, name: SEGMENTED_NAME });
        await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
        // Devin's row, by the name it shows: as the store keeps it, or as it
        // is stored.
        segmentedRead.held = await p.waitForFunction(function (want) {
          const row = Array.prototype.filter.call(document.querySelectorAll('#reports-list li'), function (node) {
            const strong = node.querySelector('strong');
            return !!strong && (strong.textContent === want.kept || strong.textContent === want.stored);
          })[0];
          if (!row) return null;
          row.dataset.zcRow = 'segmented';
          return row.querySelector('strong').textContent;
        }, { kept: SEGMENTED_KEPT, stored: SEGMENTED_NAME }, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); });
        segmentedRead.shown.push({
          label: 'name',
          drawn: await h.drawnAsWritten(p, '#reports-list [data-zc-row="segmented"] strong', SEGMENTED_KEPT)
        });
        await p.locator('#reports-list [data-zc-row="segmented"] button').click();
        await p.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body');
          return !!body && /^Retract your report about /.test(body.textContent.trim());
        }, null, { timeout: 5000 });
        // The name as the row drew it, so that the quote is found either way.
        segmentedRead.shown.push({
          label: 'the question',
          drawn: await h.quotedAsWritten(p, '.modal-backdrop .modal-body p', segmentedRead.held)
        });
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Cancel');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        segmentedRead.stored = await p.evaluate(function (uid) {
          return JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users))[uid].displayName;
        }, named.devin);
      } catch (err) {
        // The check below says so, rather than the spec stopping here.
        segmentedRead.error = String(err && err.message || err).split('\n')[0];
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      settingsRead.error = String(err && err.message || err).split('\n')[0];
    } finally {
      await settingsSession.context.close();
    }
    // The ones not drawn as written first, each as its reader reads it: the
    // runner shows 160 characters, which leaves no room for their lines.
    const settingsShown = settingsRead.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return one.label + (drawn.ok ? ' ' : ' NOT ') + JSON.stringify(typeof drawn.read === 'string' ? drawn.read : drawn.read.join(' / '));
    });
    t.check('Settings\' list of reports draws a name and a detail written right to left in their own direction, and so does the question asked before one is retracted; an English name reads from the left as written',
      !settingsRead.error && settingsRead.shown.length === 4 && settingsRead.shown.every(asWritten) && settingsSession.errors.length === 0,
      (settingsRead.error ? settingsRead.error + '; ' : '') + (settingsSession.errors.length ? settingsSession.errors[0] + '; ' : '') +
        'as their readers read them: ' + settingsShown.join(', '));
    // And where the name is drawn in its row. With dir="auto" on the
    // <strong>, which the row's column (.stack, a flex column) makes a block,
    // "נועה ל." was lined up on the side its direction starts on: drawn at
    // x=223-274 at 1280x800 with the line under it, the reason and the time,
    // starting at 129, and at 135-186 against 41 at 390x844, out of line with
    // Sam's name in the next row. The order of its words was right, so the
    // check above passed. Each left edge is measured with a DOM Range, in the
    // session above once the rows are drawn, and they have to be the same to
    // the pixel. A failure after that is the check above's to report.
    const rowPlaced = settingsRead.placed;
    t.check('and the list keeps a name written right to left at the left of its row, where the line under it starts',
      !!rowPlaced && Math.abs(rowPlaced.name[0] - rowPlaced.meta) < 1,
      rowPlaced
        ? 'the name drawn at x=' + Math.round(rowPlaced.name[0]) + '-' + Math.round(rowPlaced.name[1]) +
          ', the line under it from x=' + Math.round(rowPlaced.meta)
        : (settingsRead.error || 'the row was not found'));

    // And a name stored with a character that separates segments of a line
    // in it. Unicode puts U+000B, one of the three, back at the level of its
    // paragraph, inside an isolate or not, so in the row's span it took the
    // <strong>'s left-to-right where it stood and split the name in two:
    // stored as "נועה" then U+000B and " ל.", Devin's name read "ל . נועה"
    // from the right in the row and in the question, at 390x844 and at
    // 1280x800, where with dir="auto" on the <strong> the row read it as
    // written. The store reads a name with a space in its place
    // (ZC.util.withoutDirectionControls). The name is written past the app's
    // own saves, as another account's client can store it, in the session
    // above once its reads are done. The row is read against the name the
    // store keeps (harness.drawnAsWritten), which takes a U+000B for a space,
    // so only the order of its words tells the two apart; the question is
    // read with the name as the row drew it, in its place
    // (harness.quotedAsWritten). The name is still stored that way once they
    // are read, so what keeps the U+000B off these lines is the store's read,
    // not a write that took it out.
    const segmentedShown = segmentedRead.shown.slice().sort(function (a, b) {
      return (asWritten(a) ? 1 : 0) - (asWritten(b) ? 1 : 0);
    }).map(function (one) {
      const drawn = one.drawn;
      if (!drawn || !drawn.read.length) return one.label + ' not drawn';
      return one.label + (drawn.ok ? ' ' : ' NOT ') + JSON.stringify(typeof drawn.read === 'string' ? drawn.read : drawn.read.join(' / '));
    });
    const segmentedWhy = settingsRead.error || segmentedRead.error;
    t.check('and a name stored with U+000B in it, which separates segments of a line, is drawn as written in its row and in the question, with the name still stored that way',
      !segmentedWhy && segmentedRead.shown.length === 2 && segmentedRead.shown.every(asWritten) &&
        segmentedRead.stored === SEGMENTED_NAME && settingsSession.errors.length === 0,
      (segmentedWhy ? segmentedWhy + '; ' : '') + (settingsSession.errors.length ? settingsSession.errors[0] + '; ' : '') +
        'stored ' + JSON.stringify(segmentedRead.stored) + '; as its reader reads it: ' + segmentedShown.join(', '));

    /* ---- a name that shows nothing, in Settings' list ---- */

    // A report about an account the page cannot see is named "an account you
    // can no longer see" (above). One about an account it can see, whose
    // name shows nothing, was named so as well: with Devin reported, and his
    // name written straight into the demo store as U+2069 and U+202E, which
    // the store reads as empty, his row read "an account you can no longer
    // see", and the question asked before a retraction "Retract your report
    // about an account you can no longer see?", at 390x844 and at 1280x800,
    // while his conversation's header named him "Someone". As U+001C and
    // U+0085, which the store reads as two spaces, as two U+200F, which it
    // keeps, and as two U+200B, the row was blank, and the question read
    // "Retract your report about ?". So, in a session of its own, Devin is
    // reported through the store, and his name is written past the app's own
    // saves, as another account's client can store it, as each of those four
    // in turn. With Settings loaded again each time, his row and the question
    // have to name him "Someone", as the matches page does. The question is
    // read without the marks that set the name apart, as its reader sees it.
    const BLANK_NAMES = [
      ['U+2069 U+202E', '\u2069\u202E'],
      ['U+001C U+0085', '\u001C\u0085'],
      ['two U+200F', '\u200F\u200F'],
      ['two U+200B', '\u200B\u200B']
    ];
    const blankRead = [];
    let blankError = null;
    const blankSession = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = blankSession.page;
      await h.signIn(p, ctx.base);
      const devin = await p.evaluate(async function () {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const list = await store.getMatches(me);
        const match = list.filter(function (m) { return /devin/.test(m.otherUid); })[0];
        await store.reportUser(me, match.otherUid, 'other', '');
        return match.otherUid;
      });
      for (const blank of BLANK_NAMES) {
        await p.evaluate(function (want) {
          const store = window.ZC.store;
          const users = JSON.parse(localStorage.getItem(store.KEYS.users));
          users[want.uid].displayName = want.name;
          localStorage.setItem(store.KEYS.users, JSON.stringify(users));
        }, { uid: devin, name: blank[1] });
        await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
        // Attached, not shown: a name drawn as nothing leaves the row's name
        // 0px wide, and the check has to read it to say so.
        await p.waitForSelector('#reports-list li strong', { state: 'attached', timeout: 5000 });
        const row = await p.evaluate(function () { return document.querySelector('#reports-list li strong').textContent; });
        await p.locator('#reports-list li button').first().click();
        const question = await p.waitForFunction(function () {
          const body = document.querySelector('.modal-backdrop .modal-body p');
          const seen = body ? body.textContent.replace(/[\u2066-\u2069]/g, '') : '';
          return /^Retract your report about /.test(seen) ? seen : null;
        }, null, { timeout: 5000 }).then(function (handle) { return handle.jsonValue(); });
        await h.waitOutRun(p);
        await h.clickModalAction(p, 'Cancel');
        await p.waitForSelector('.modal-backdrop', { state: 'detached' });
        blankRead.push({ label: blank[0], row: row, question: question });
      }
    } catch (err) {
      // The check below says so, rather than the spec stopping here.
      blankError = String(err && err.message || err).split('\n')[0];
    } finally {
      await blankSession.context.close();
    }
    const namedSomeone = function (one) {
      return one.row === 'Someone' &&
        one.question === 'Retract your report about Someone? The project owner will no longer see it.';
    };
    // A character the runner's line would draw as nothing, by its code point.
    const codePoints = function (text) {
      return String(text).replace(/[\u0000-\u001F\u0085\u200B-\u200F\u2066-\u2069\u202A-\u202E]/g, function (c) {
        return '<' + c.charCodeAt(0).toString(16).toUpperCase() + '>';
      });
    };
    // The ones not named "Someone" first, as their readers read them: the
    // runner shows 160 characters.
    t.check('a report about an account the page can see, whose name shows nothing, names it "Someone" in Settings\' list and in the question asked before it is retracted, not "an account you can no longer see": two controls, two characters that end a paragraph, two marks or two zero-width spaces',
      !blankError && blankRead.length === BLANK_NAMES.length && blankRead.every(namedSomeone) && blankSession.errors.length === 0,
      (blankError ? blankError + '; ' : '') + (blankSession.errors.length ? blankSession.errors[0] + '; ' : '') +
        blankRead.slice().sort(function (a, b) { return (namedSomeone(a) ? 1 : 0) - (namedSomeone(b) ? 1 : 0); }).map(function (one) {
          if (namedSomeone(one)) return one.label + ' Someone';
          const about = /^Retract your report about (.*)\? The project/.exec(one.question || '');
          return 'NOT ' + one.label + ': row ' + JSON.stringify(codePoints(one.row)) +
            ', question ' + JSON.stringify(codePoints(about ? about[1] : one.question));
        }).join(', '));

    /* ---- the other branch: report, then accept the block ---- */
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#match-list .match-row');

    // The seed ships two conversations; this one takes the other, so the
    // subject above keeps the state the checks above described. The uid comes
    // from the store because the row markup carries a match id, not a person.
    const target = await page.evaluate(function (avoid) {
      return window.ZC.store.getMatches(window.ZC.auth.current.uid).then(function (list) {
        const pick = list.filter(function (match) {
          return ((match.other && match.other.displayName) || '').trim() !== avoid;
        })[0];
        return pick ? { uid: pick.otherUid, name: (pick.other.displayName || '').trim() } : null;
      });
    }, subject);
    if (!t.check('a second seeded conversation is there to block', !!target, 'subject=' + subject)) return;

    await page.locator('#match-list .match-row', { hasText: target.name }).first().click();
    await page.waitForSelector('#chat:not(.hidden)');
    await page.click('#chat-menu');
    await h.clickModalAction(page, 'Report');
    await page.waitForSelector('.modal-backdrop select.select');
    await page.selectOption('.modal-backdrop select.select', { index: 1 });
    await page.fill('.modal-backdrop textarea.textarea', DETAILS);
    await h.clickModalAction(page, 'Send report');

    // Two confirmations, in this order: the report's "also block?" follow-up,
    // and then the one endMatch asks before it touches anything.
    const offeredHere = await confirmBlock(page, h, 'Also block ' + target.name);
    const confirmedHere = await confirmBlock(page, h, 'Blocking ' + target.name);
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });

    // endMatch redraws the list as soon as the unmatch lands and only then
    // writes the block, so the success toast — the one sentence that claims
    // both halves went through — is what the store reads below must wait for.
    // A failure gets its own wording instead, and the checks report it.
    const settled = await page.waitForFunction(function () {
      const host = document.querySelector('.toast-host');
      return !!host && /is blocked and the match is gone/.test(host.textContent);
    }, null, { timeout: 10000 }).then(function () { return true; }, function () { return false; });
    t.check('the app says the block and the unmatch both went through', settled);

    const rowsLeft = await page.locator('#match-list .match-row').count();
    t.check('the blocked conversation leaves the list', rowsLeft === 1, 'rows=' + rowsLeft);

    // It was the one open, so it closes with the match, and both dialogs
    // called it this conversation. The section above holds the other half:
    // with somebody else's open, that one stays.
    const closedHere = await page.evaluate(function () {
      return { open: !document.getElementById('chat').classList.contains('hidden'), m: window.ZC.util.qs('m') };
    });
    t.check('blocking the person whose conversation is open closes it, and both dialogs call it this conversation',
      !closedHere.open && closedHere.m === null &&
        called(offeredHere) === 'this conversation' && called(confirmedHere) === 'this conversation',
      'dialogs: ' + called(offeredHere) + ' / ' + called(confirmedHere) + '; after: ' + JSON.stringify(closedHere));

    const after = await page.evaluate(function () {
      const uid = window.ZC.auth.current.uid;
      return Promise.all([
        window.ZC.store.getUser(uid),
        window.ZC.store.getMatches(uid),
        window.ZC.store.getMyReports(uid)
      ]).then(function (out) {
        return {
          blocked: (out[0] && out[0].blocked) || [],
          matched: out[1].map(function (match) { return match.otherUid; }),
          reports: out[2].length
        };
      });
    });

    t.check('the block is recorded on the user document',
      after.blocked.indexOf(target.uid) !== -1, 'blocked=' + after.blocked.join(','));
    // Both halves, in the order the code does them: had the block landed first
    // and the unmatch failed, this is the check that would have caught it.
    t.check('the unmatch went through with it',
      after.matched.length === 1 && after.matched.indexOf(target.uid) === -1,
      'matches=' + after.matched.join(','));

    // Asked as things stand, the deck cannot show the block doing anything.
    // Every conversation carries this account's own swipe on the other person —
    // a match needs a like, the seed writes one for each, and the unmatch turns
    // it into a pass — and somebody already swiped is out of the deck whatever
    // the block list says. Measured: with both block filters deleted from the
    // shipped store, this check passed as it was first written. So the swipe is
    // taken back first, through the undoSwipe a rewind uses, which the store
    // allows now that there is no match to protect; after that the block is
    // the only thing that can keep this person out.
    const deck = await page.evaluate(function (them) {
      const store = window.ZC.store;
      const uid = window.ZC.auth.current.uid;
      return store.undoSwipe(uid, them).then(function () {
        return Promise.all([store.getSwipes(uid), store.listCandidates(uid, { limit: 60 })]);
      }).then(function (out) {
        return {
          liked: out[0].some(function (swipe) { return swipe.to === them; }),
          candidates: out[1].map(function (user) { return user.uid; })
        };
      });
    }, target.uid);
    t.check('the block alone keeps the blocked person out of the deck',
      !deck.liked && deck.candidates.indexOf(target.uid) === -1,
      (deck.liked ? 'a swipe on them is still stored, so this measured the swipe filter; ' : '') +
      (deck.candidates.indexOf(target.uid) !== -1 ? target.name + ' is a candidate again; ' : '') +
      'candidates=' + deck.candidates.length);
    t.check('blocking leaves the report on file', after.reports === 1, 'stored=' + after.reports);
  }
};
