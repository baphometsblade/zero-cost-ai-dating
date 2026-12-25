/* ==========================================================================
   Zero Cost AI Dating — the landing page

   The page opens on a companion who has already said hello. This swaps in
   whichever face is pressed, and takes what was typed over to the chat, where
   it is the first thing said. Without it, the faces are links to each one's
   own page and everything else on the page still reads.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const $ = ZC.util.$;
  const SAY_KEY = 'zc.companion.say';
  const talk = $('#talk');
  const text = $('#talk-text');

  let shown = null;
  async function show(uid, link) {
    shown = uid;
    let person;
    try { person = await ZC.shell.person(uid); } catch (err) { person = null; }
    // Another face was pressed while this one was being fetched.
    if (shown !== uid) return;
    if (!person) { window.location.href = link.href; return; }
    talk.className = 'talk of-' + uid;
    talk.dataset.with = uid;
    $('#talk-face').src = 'img/people/' + uid + '-cut.svg';
    $('#talk-name').textContent = person.name;
    $('#talk-line').textContent = person.tagline;
    $('#talk-hello').textContent = person.hello;
    $('#talk-label').textContent = 'Write back to ' + person.name;
    text.placeholder = 'Write back to ' + person.name;
    ZC.util.$$('[data-pick]').forEach(function (one) {
      if (one === link) one.setAttribute('aria-current', 'true');
      else one.removeAttribute('aria-current');
    });
  }

  $('.faces').addEventListener('click', function (event) {
    const link = event.target.closest('[data-pick]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
    event.preventDefault();
    show(link.dataset.pick, link);
  });

  $('#talk-form').addEventListener('submit', function (event) {
    event.preventDefault();
    const uid = talk.dataset.with;
    try {
      if (text.value.trim()) window.sessionStorage.setItem(SAY_KEY, JSON.stringify({ uid: uid, text: text.value.trim() }));
    } catch (err) { /* the chat opens without it */ }
    window.location.href = 'chat.html?with=' + encodeURIComponent(uid);
  });

  $('#plans-tell').addEventListener('click', function () { ZC.shell.offer(); });

  // Sent here by the account page, which has nobody left to show.
  try {
    if (window.sessionStorage.getItem('zc.companion.deleted')) {
      window.sessionStorage.removeItem('zc.companion.deleted');
      ZC.ui.toast('Everything was deleted: your chats, your companions and your plan.', 'success', 8000);
    }
  } catch (err) { /* nothing was kept */ }

  ZC.api.count('landing');
})();
