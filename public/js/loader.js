/* ==========================================================================
   Zero Cost AI Dating — the page's scripts, run in order
   Every page but 404's ends its body with one tag for this file, whose
   data-scripts attribute names the page's own scripts in the order they run:

     <script src="js/loader.js" data-scripts="js/utils.js … js/app.js js/dashboard.js"></script>

   It adds a script tag for each, with async = false. Tags added by a script
   that way run in the order they were added, one after another, and after
   every tag added that way before them. firebase-config.js adds the
   Firebase SDK's tags that way from <head>, and only on a page with a real config,
   so the page's scripts run after the SDK where there is one, and demo mode,
   which never uses the SDK, never downloads it (about 150 KB compressed).
   The tags could not simply stay in the HTML: a tag there is fetched
   whatever the mode, and the one way to make it conditional before the
   parser reaches it, document.write, is banned by tests/injection.test.js.

   What this changes for the scripts it runs: as before, they run once the
   HTML above this tag has been parsed, but no longer before
   DOMContentLoaded. Each one that waits for that event checks
   document.readyState first. The window's load event still waits for them.

   It also holds every form's submit, for good (see below), because the
   forms are drawn before the scripts that send them have run.
   ========================================================================== */
(function () {
  'use strict';

  // The page's own scripts and nothing else: a file in js/, named the way
  // every file there is. A name that is not one is refused rather than run.
  var LOCAL_SCRIPT = /^js\/[a-z0-9-]+\.js$/;

  // No form on these pages is the browser's to send. Each is its page
  // script's, which reads it and calls the store or Firebase; none has an
  // action or a method, as there is nothing on this static site to send one
  // to. A form submitted before its script had run (Enter in a sign-in box a
  // password manager filled while the scripts were still loading) was sent
  // anyway, as a GET to the page itself with every named field in the query:
  // the email and the password in the address bar, the history and the
  // host's request log. So a submit is held here, from before any of those
  // scripts can run, and always: each page script's handler still runs, and
  // each already stops the browser's own send. Capture, so that it is first.
  document.addEventListener('submit', function (event) {
    event.preventDefault();
  }, true);

  var me = document.currentScript;
  var named = me ? String(me.getAttribute('data-scripts') || '') : '';
  var srcs = named.split(/\s+/).filter(Boolean);
  if (!srcs.length) {
    console.error('[zc] loader.js found no data-scripts to run.');
    return;
  }

  // Where js/ is from here: '' beside this page, '../' from a page in a folder
  // of its own, such as companions/maya-okonkwo.html.
  var up = String(me.getAttribute('src') || '').replace(/js\/loader\.js(?:[?#].*)?$/, '');

  var parent = me.parentNode || document.body || document.head;
  for (var i = 0; i < srcs.length; i += 1) {
    if (!LOCAL_SCRIPT.test(srcs[i])) {
      console.error('[zc] loader.js will not run "' + srcs[i] + '": only scripts in js/ are run.');
      continue;
    }
    var tag = document.createElement('script');
    tag.src = up + srcs[i];
    tag.async = false;
    parent.appendChild(tag);
  }
})();
