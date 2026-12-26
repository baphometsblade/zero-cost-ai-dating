/* What somebody keeps off their card stays off "Why this card, in full". */
'use strict';

/**
 * Give every account the deck could show the two display switches as asked,
 * written straight into the demo store as each account's own profile editor
 * stores them, then reload the deck and read the top card's age and, in its
 * full explanation, the rows of the score and the line under them.
 * @param {Object} p a Playwright Page signed in on the deck
 * @param {{age:boolean, distance:boolean}} shown what showAge and showDistance are set to
 * @returns {Promise<{age:string, rows:string[], note:string}>}
 */
async function readWith(p, shown) {
  await p.evaluate(function (value) {
    const store = window.ZC.store;
    return store.listCandidates(window.ZC.auth.current.uid, { limit: 1000 }).then(function (list) {
      const users = JSON.parse(localStorage.getItem(store.KEYS.users));
      list.forEach(function (doc) {
        users[doc.uid].profile.showAge = value.age;
        users[doc.uid].profile.showDistance = value.distance;
      });
      localStorage.setItem(store.KEYS.users, JSON.stringify(users));
    });
  }, shown);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#deck-stack .swipe-card .swipe-name', { state: 'attached', timeout: 5000 });
  const age = await p.evaluate(function () {
    const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
    const node = card && card.querySelector('.swipe-age');
    return node ? node.textContent.trim() : '';
  });
  await p.click('#btn-info');
  await p.waitForSelector('#deck-details:not(.hidden) #details-body strong', { timeout: 5000 });
  const read = await p.evaluate(function () {
    const body = document.getElementById('details-body');
    // The score's rows, "Shared interests 88% · weight 28%", and no other.
    const rows = Array.prototype.map.call(body.querySelectorAll('.spread'), function (row) {
      return row.textContent.replace(/\s+/g, ' ').trim();
    }).filter(function (text) { return /\d+% · weight \d+%$/.test(text); });
    const lines = Array.prototype.map.call(body.querySelectorAll('p'), function (node) { return node.textContent; });
    return { rows: rows, note: lines.filter(function (text) { return /off their card/.test(text); })[0] || '' };
  });
  await p.click('#btn-info');
  return { age: age, rows: read.rows, note: read.note };
}

module.exports = {
  title: 'What a card keeps hidden',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    // A row reads "Age90% · weight 8%": the label, then its per cent.
    const named = function (rows, label) {
      return rows.some(function (row) { return new RegExp('^' + label + '\\s*\\d+%').test(row); });
    };

    // Shown, the control: the card has an age and the panel has both rows, so
    // the checks after it cannot pass on a panel that never had them.
    const shown = await readWith(page, { age: true, distance: true });
    t.check('with the age and the distance shown, the top card has its age and "Why this card, in full" a row for each',
      /^\d+$/.test(shown.age) && named(shown.rows, 'Age') && named(shown.rows, 'Distance') && !shown.note,
      JSON.stringify(shown));

    // The age alone kept off the card: its row goes, the distance's stays.
    const ageKept = await readWith(page, { age: false, distance: true });
    t.check('with the age alone kept off the card, "Why this card, in full" prints no row for it, keeps the distance\'s, and says the age still counts',
      ageKept.age === '' && !named(ageKept.rows, 'Age') && named(ageKept.rows, 'Distance') &&
        /^Their age counts as well/.test(ageKept.note),
      JSON.stringify(ageKept));

    // The distance alone kept off the card: its row goes, the age's stays.
    const distanceKept = await readWith(page, { age: true, distance: false });
    t.check('with the distance alone kept off the card, "Why this card, in full" prints no row for it, keeps the age\'s, and says the distance still counts',
      /^\d+$/.test(distanceKept.age) && named(distanceKept.rows, 'Age') && !named(distanceKept.rows, 'Distance') &&
        /^Their distance counts as well/.test(distanceKept.note),
      JSON.stringify(distanceKept));

    // Both kept off the card: no age on it, and no row for either in the
    // panel, whose last line says both still count.
    const bothKept = await readWith(page, { age: false, distance: false });
    t.check('with both kept off the card, "Why this card, in full" prints no row for the age or the distance, and says both still count',
      bothKept.age === '' && !named(bothKept.rows, 'Age') && !named(bothKept.rows, 'Distance') && bothKept.rows.length > 0 &&
        /^Their age and their distance count as well/.test(bothKept.note),
      JSON.stringify(bothKept));
  }
};
