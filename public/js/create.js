/* ==========================================================================
   Zero Cost AI Dating — making a companion

   The form shows who is taking shape beside it. The server reads what was
   typed again and has the last word (server/made.mjs); when it refuses a
   field, the reason is put under that field.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const $$ = ZC.util.$$;
  const form = $('#make-form');
  const go = $('#make-go');

  const WHY = {
    name: 'Use a first name: letters, up to 20 of them.',
    age: 'Pick an age from 21 to 80.',
    vibe: 'Pick at least one.',
    likes: 'Add at least two things, with a comma between them.',
    job: 'That can\'t be used here.',
    about: 'That can\'t be used here. Keep it clean, and about somebody grown up and made up.'
  };

  function picked(name) { return $$('input[name="' + name + '"]:checked', form).map(function (i) { return i.value; }); }

  function read() {
    return {
      name: $('#make-name').value.trim(), age: Number($('#make-age').value), pronouns: picked('pronouns')[0], vibe: picked('vibe'),
      job: $('#make-job').value.trim(), likes: $('#make-likes').value.split(',').map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 5),
      about: $('#make-about').value.trim(), colour: picked('colour')[0]
    };
  }

  function draw() {
    const now = read();
    $('#make-card').className = 'person of-' + now.colour;
    $('#make-face').textContent = Array.from(now.name || '?')[0].toUpperCase();
    $('#make-title').textContent = (now.name || 'Somebody') + ', ' + (now.age || 30);
    const says = [now.vibe.length ? now.vibe.join(' and ') : '', now.job, now.likes.length ? 'Loves ' + now.likes.join(', ') : ''].filter(Boolean).join('. ');
    $('#make-line').textContent = says ? says.charAt(0).toUpperCase() + says.slice(1) + '.' : 'Fill in the form and they take shape here.';
  }

  function wrong(field, text) {
    $$('[data-field]', form).forEach(function (box) {
      const mine = box.dataset.field === field;
      box.classList.toggle('has-error', mine);
      const line = $('.field-error', box);
      if (line) line.textContent = mine ? text || WHY[field] : '';
      const input = $('input, textarea', box);
      if (mine) { input.setAttribute('aria-invalid', 'true'); input.focus(); } else { input.removeAttribute('aria-invalid'); }
    });
  }

  form.addEventListener('input', draw);
  form.addEventListener('change', function (event) {
    // Two ways of talking at most: a third takes the place of the first.
    if (event.target.name === 'vibe' && picked('vibe').length > 2) {
      $$('input[name="vibe"]:checked', form).find(function (i) { return i !== event.target; }).checked = false;
    }
    draw();
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    const now = read();
    $('#make-problem').textContent = '';
    const missing = !now.name ? 'name' : !(now.age >= 21 && now.age <= 80) ? 'age' : !now.vibe.length ? 'vibe' : now.likes.length < 2 ? 'likes' : '';
    wrong(missing);
    if (missing) return;
    ZC.ui.setBusy(go, true, 'Making them…');
    // Somebody new says they are an adult by pressing the same button.
    const known = ZC.api.known() ? { ok: true } : await ZC.api.start();
    const said = known.ok ? await ZC.api.ask('/companions', now) : known;
    ZC.ui.setBusy(go, false);
    if (said.ok) { window.location.href = 'chat.html?with=' + said.made.uid; return; }
    if (said.error === 'spec') wrong(said.field);
    else if (said.error === 'plan') ZC.shell.offer({ title: 'You have made ' + (said.cap === 1 ? 'your one' : 'all ' + said.cap), text: 'Delete one below to make room, or look at what a bigger plan has.', needs: said.needs });
    else $('#make-problem').textContent = ZC.api.why(said);
  });

  async function drop(one) {
    const sure = await ZC.ui.confirm('This deletes ' + one.spec.name + ', every message with them and everything they remember. It cannot be undone.',
      { title: 'Delete ' + one.spec.name + '?', confirmLabel: 'Delete', variant: 'danger' });
    if (!sure) return;
    const said = await ZC.api.ask('/companions/delete', { uid: one.uid });
    if (said.ok) list(); else ZC.ui.toast(ZC.api.why(said), 'error');
  }

  async function list() {
    if (!ZC.api.known()) {
      go.textContent = 'I\'m 18 or over. Start talking';
      $('#make-terms').classList.remove('hidden');
      return;
    }
    const said = await ZC.api.ask('/companions');
    if (said.error === 'who') return;
    // Leaving the list out would look like they had been deleted.
    if (!said.ok) {
      $('#mine').classList.remove('hidden');
      $('#mine-list').replaceChildren(el('li', { text: 'Any you made are not shown just now. ' + ZC.api.why(said) }));
      return;
    }
    $('#mine').classList.toggle('hidden', !said.made.length);
    $('#mine-title').textContent = 'Made by you: ' + said.made.length + ' of ' + said.cap;
    $('#mine-list').replaceChildren.apply($('#mine-list'), said.made.map(function (one) {
      return el('li', {}, [
        el('a', { class: 'match-row of-' + one.spec.colour, attrs: { href: 'chat.html?with=' + one.uid } }, [
          ZC.shell.face({ uid: one.uid, name: one.spec.name, made: true }, { class: 'match-row-avatar' }),
          el('span', { class: 'match-row-body' }, [
            el('span', { class: 'match-row-name', text: one.spec.name + ', ' + one.spec.age }),
            el('span', { class: 'match-row-preview', text: one.spec.vibe.join(' and ') + ', loves ' + one.spec.likes.join(', ') })
          ])
        ]),
        el('button', { class: 'btn btn-ghost btn-sm', text: 'Delete', attrs: { type: 'button', 'aria-label': 'Delete ' + one.spec.name }, on: { click: function () { drop(one); } } })
      ]);
    }));
  }

  draw();
  list();
})();
