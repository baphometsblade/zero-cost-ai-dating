/* Leaving Settings with a change its Save button has not stored asks first. */
'use strict';

/**
 * Open Settings, do `act` there, then leave by the nav's Discover link, and
 * count the Leave-site questions the way out asked. The harness answers each
 * one Leave.
 * @param {Object} page a Playwright Page, signed in
 * @param {Object} ctx the spec's context
 * @param {function(Object): Promise<void>} act what is done in Settings first
 * @returns {Promise<number>}
 */
async function leaveAfter(page, ctx, act) {
  let asked = 0;
  const count = function (dialog) { if (dialog.type() === 'beforeunload') asked += 1; };
  await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
  await ctx.harness.formReady(page, '#discovery-form');
  // The account card is filled in the same task that wires the page.
  await page.waitForFunction(function () { return document.getElementById('input-email').value !== ''; });
  await act(page);
  page.on('dialog', count);
  try {
    await page.locator('header.nav a[href$="dashboard.html"]:not(.nav-brand), nav.tabbar a[href$="dashboard.html"]')
      .locator('visible=true').first().click();
    await page.waitForURL(ctx.harness.pageUrl('dashboard'));
  } finally {
    page.off('dialog', count);
  }
  return asked;
}

/**
 * The signed-in account as the demo store holds it.
 * @param {Object} page a Playwright Page, signed in
 * @returns {Promise<{discoverable:*, name:*}>}
 */
function stored(page) {
  return page.evaluate(function () {
    const doc = JSON.parse(localStorage.getItem(window.ZC.store.KEYS.users))[window.ZC.auth.current.uid];
    return { discoverable: doc.preferences.discoverable, name: doc.displayName };
  });
}

module.exports = {
  title: 'Leaving Settings with a change not saved',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    await ctx.harness.signIn(page, ctx.base);
    const before = await stored(page);

    // "Show me in other people's decks" is saved by Save preferences, and
    // left clicked off it was dropped without a word: measured on 68e3c1e,
    // leaving by this link asked nothing at 390x844 and at 1280x800, and the
    // account stayed in every deck. Nothing changed, and a switch clicked off
    // and on again, ask nothing, so the check cannot pass on a page that asks
    // every time or on every click.
    const idle = await leaveAfter(page, ctx, async function (p) {
      await p.click('#discovery-heading');
    });
    const putBack = await leaveAfter(page, ctx, async function (p) {
      await p.click('label.switch:has(#switch-discoverable)');
      await p.click('label.switch:has(#switch-discoverable)');
    });
    const paused = await leaveAfter(page, ctx, async function (p) {
      await p.click('label.switch:has(#switch-discoverable)');
    });
    const afterPaused = await stored(page);
    // Saved, it is stored, and leaving asks nothing again.
    const saved = await leaveAfter(page, ctx, async function (p) {
      await p.click('label.switch:has(#switch-discoverable)');
      await p.click('#save-discovery');
      await p.waitForFunction(function () { return /Saved/.test(document.getElementById('discovery-status').textContent); });
    });
    const afterSaved = await stored(page);
    t.check('leaving Settings with "Show me in other people\'s decks" clicked off and not saved asks first; with nothing changed, with the switch clicked off and on again, or once saved, it does not',
      idle === 0 && putBack === 0 && paused === 1 && afterPaused.discoverable !== false && saved === 0 &&
        afterSaved.discoverable === false,
      JSON.stringify({ idle: idle, putBack: putBack, paused: paused, storedAfterLeaving: afterPaused.discoverable,
        saved: saved, storedOnceSaved: afterSaved.discoverable }));

    // The display name has a Save button of its own, and was dropped the same
    // way, by the same link: 0 questions on 68e3c1e.
    const renamed = await leaveAfter(page, ctx, async function (p) {
      await p.fill('#input-name', 'Renamed Before Leaving');
    });
    const afterRenamed = await stored(page);
    const typedBack = await leaveAfter(page, ctx, async function (p) {
      await p.fill('#input-name', 'Renamed Before Leaving');
      await p.fill('#input-name', before.name);
    });
    // Saved, it is stored, and leaving asks nothing again. With the name
    // compared against the one the page loaded with, leaving after a saved
    // rename asked once, at 390x844 and at 1280x800.
    const nameSaved = await leaveAfter(page, ctx, async function (p) {
      await p.fill('#input-name', 'Renamed And Saved');
      await p.click('#save-account');
      await p.waitForFunction(function () { return /Saved/.test(document.getElementById('account-status').textContent); });
    });
    const afterNameSaved = await stored(page);
    t.check('and leaving it with the display name changed and not saved asks first too; with the name typed back as it was, or once saved, it does not',
      renamed === 1 && afterRenamed.name === before.name && typedBack === 0 &&
        nameSaved === 0 && afterNameSaved.name === 'Renamed And Saved',
      JSON.stringify({ renamed: renamed, storedAfterLeaving: afterRenamed.name, typedBack: typedBack,
        saved: nameSaved, storedOnceSaved: afterNameSaved.name }));
  }
};
