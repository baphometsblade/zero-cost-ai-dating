/* ==========================================================================
   Zero Cost AI Dating — browsing the companions

   All 31 are in companions.html already. This narrows them by temperament and
   by any word about them, keeps the choice in the address so it can be shared
   or come back to, and adds the ones this visitor made.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const find = $('#browse-find');
  const chips = ZC.util.$$('[data-vibe-pick]');
  const rows = ZC.util.$$('#people > li');
  let words = [];

  /** Letters only, no accents, so "cafe" finds "café". */
  function plain(text) { return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

  function draw() {
    const asked = plain(find.value).split(/\s+/).filter(Boolean);
    const vibe = (chips.find(function (c) { return c.getAttribute('aria-pressed') === 'true'; }) || { dataset: {} }).dataset.vibePick || '';
    let shown = 0;
    rows.forEach(function (row, i) {
      const fits = (!vibe || row.dataset.vibe.split(' ').indexOf(vibe) !== -1) &&
        asked.every(function (word) { return words[i].indexOf(word) !== -1; });
      row.classList.toggle('hidden', !fits);
      if (fits) shown += 1;
    });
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
    words = rows.map(function (row) { return about[row.querySelector('a').getAttribute('href').replace(/^companions\/|\.html$/g, '')] || ''; });
    find.value = ZC.util.qs('q') || '';
    const vibe = ZC.util.qs('vibe');
    press(chips.find(function (c) { return c.dataset.vibePick === vibe; }), true);
    $('#browse-tools').classList.remove('is-waiting');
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
        return el('li', {}, [el('a', { class: 'person of-' + one.spec.colour, attrs: { href: 'chat.html?with=' + one.uid } }, [
          ZC.shell.face({ uid: one.uid, name: one.spec.name, made: true }, { class: 'portrait' }),
          el('strong', { class: 'person-name', text: one.spec.name + ', ' + one.spec.age }),
          el('span', { class: 'person-line', text: one.spec.about || 'Loves ' + one.spec.likes.join(', ') })
        ])]);
      }));
    });
  }
  ZC.api.count('browse');
})();
