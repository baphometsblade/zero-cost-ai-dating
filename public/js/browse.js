/* ==========================================================================
   Zero Cost AI Dating — browsing the companions

   All 31 are in companions.html already. This adds the ones this visitor
   made, narrows both lists by temperament and by any word about them, and
   keeps the choice in the address so it can be shared or come back to.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const find = $('#browse-find');
  const chips = ZC.util.$$('[data-vibe-pick]');
  /** Everything findable about each row, the 31 and the ones this visitor made alike. */
  const words = new WeakMap();
  let ready = false;

  /** Letters only, no accents, so "cafe" finds "café". */
  function plain(text) { return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

  function draw() {
    const asked = plain(find.value).split(/\s+/).filter(Boolean);
    const vibe = (chips.find(function (c) { return c.getAttribute('aria-pressed') === 'true'; }) || { dataset: {} }).dataset.vibePick || '';
    // The ones they made are narrowed too. Left out, a search that matched
    // nobody said "Nobody like that yet" beside their own companion.
    const mine = ZC.util.$$('#mine-list > li');
    const rows = ZC.util.$$('#people > li').concat(mine);
    let shown = 0;
    let shownMine = 0;
    rows.forEach(function (row) {
      const about = words.get(row) || '';
      const fits = (!vibe || row.dataset.vibe.split(' ').indexOf(vibe) !== -1) &&
        asked.every(function (word) { return about.indexOf(word) !== -1; });
      row.classList.toggle('hidden', !fits);
      if (fits) shown += 1;
      if (fits && mine.indexOf(row) !== -1) shownMine += 1;
    });
    // A heading over nothing is left out with its list, unless nothing at all
    // fits: then the list of 31 stays, empty, for the line that says so.
    if (mine.length) $('#mine').classList.toggle('hidden', !shownMine);
    $('#people-all').classList.toggle('hidden', shown === shownMine && shownMine > 0);
    $('#browse-count').textContent = shown === rows.length ? '' : shown + ' of ' + rows.length;
    $('#browse-none').classList.toggle('hidden', shown > 0);
    const query = new URLSearchParams();
    if (find.value.trim()) query.set('q', find.value.trim());
    if (vibe) query.set('vibe', vibe);
    window.history.replaceState(null, '', query.toString() ? '?' + query : window.location.pathname);
  }

  function press(chip, on) {
    chips.forEach(function (c) {
      const mine = c === chip && on;
      c.setAttribute('aria-pressed', String(mine));
      c.classList.toggle('is-selected', mine);
    });
  }

  chips.forEach(function (chip) {
    chip.addEventListener('click', function () { press(chip, chip.getAttribute('aria-pressed') !== 'true'); draw(); });
  });
  find.addEventListener('input', ZC.util.debounce(draw, 120));

  ZC.shell.people().then(function (people) {
    const about = {};
    people.forEach(function (p) { about[p.uid] = plain([p.name, p.city, p.job, p.tagline, p.hook, p.pronouns].concat(p.vibe, p.starters).join(' ')); });
    ZC.util.$$('#people > li').forEach(function (row) { words.set(row, about[row.querySelector('a').getAttribute('href').replace(/^companions\/|\.html$/g, '')] || ''); });
    find.value = ZC.util.qs('q') || '';
    const vibe = ZC.util.qs('vibe');
    press(chips.find(function (c) { return c.dataset.vibePick === vibe; }), true);
    $('#browse-tools').classList.remove('is-waiting');
    ready = true;
    draw();
  }).catch(function () {
    // The list is all there, only not narrowed, so the place kept for the search is given back.
    $('#browse-tools').classList.add('hidden');
  });

  if (ZC.api.known()) {
    ZC.api.ask('/companions').then(function (said) {
      if (said.error === 'who' || (said.ok && !said.made.length)) return;
      $('#mine').classList.remove('hidden');
      // Leaving them out would look like they had been deleted.
      if (!said.ok) { $('#mine-list').replaceWith(el('p', { text: 'Any you made are not shown just now. ' + ZC.api.why(said) })); return; }
      $('#mine-list').replaceChildren.apply($('#mine-list'), said.made.map(function (one) {
        const spec = one.spec;
        const row = el('li', { attrs: { 'data-vibe': (spec.vibe || []).join(' ') } }, [el('a', { class: 'person of-' + spec.colour, attrs: { href: 'chat.html?with=' + one.uid } }, [
          ZC.shell.face({ uid: one.uid, name: spec.name, made: true }, { class: 'portrait' }),
          el('strong', { class: 'person-name', text: spec.name + ', ' + spec.age }),
          el('span', { class: 'person-line', text: spec.about || 'Loves ' + spec.likes.join(', ') })
        ])]);
        words.set(row, plain([spec.name, spec.job, spec.about, spec.pronouns].concat(spec.likes, spec.vibe || []).join(' ')));
        return row;
      }));
      // A search already in the address applies to them as well.
      if (ready) draw();
    });
  }
  ZC.api.count('browse');
})();
