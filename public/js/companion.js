/* ==========================================================================
   Zero Cost AI Dating — one companion's page

   Everything on companions/<name>.html is written into it already. This only
   says "carry on" to somebody who has talked to them before, and counts that
   the page was looked at.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const uid = ZC.util.$('#main').dataset.companion;

  ZC.shell.chats().then(function (said) {
    const had = said.ok && said.chats.some(function (chat) { return chat.with === uid; });
    if (had) ZC.util.$('.btn-of').textContent = 'Carry on with ' + ZC.util.$('h1').textContent;
  });
  ZC.api.count('profile');
})();
