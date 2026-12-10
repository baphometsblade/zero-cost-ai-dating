/* ==========================================================================
   Zero Cost AI Dating — the sign-in page's view, before the first paint
   auth.html serves two forms: sign in, and, from ?mode=signup (the landing
   page's "Create your free account"), create an account, which has its own
   heading, a name field and a strength meter, and no forgot-password row.
   auth.js picks the view, but it runs at the end of the body, after the
   browser has painted the sign-in form, so every sign-up visit drew one form
   and then pushed half of it down to make room for the other: a 0.26 layout
   shift on a phone, past the 0.25 Core Web Vitals call "poor".

   This runs straight after the page's heading, before the card under it has
   been parsed, let alone painted. For a sign-up URL it writes the sign-up
   heading and marks <html data-auth-view="signup">, which style.css lays the
   form out from. auth.js still owns the view: it rewrites the heading with
   the same words and clears the mark once it has drawn its own, so a switch
   between the tabs is never overruled by a stale one. tests/auth.test.js
   holds the heading here to auth.js's PAGE_COPY.signup. Accepts what auth.js
   accepts, 'signup' and 'register', in any case.
   ========================================================================== */
(function () {
  'use strict';

  const SIGNUP_COPY = {
    title: 'Create your account',
    sub: 'Takes a minute. Matching runs on this device — your answers are never sent to an AI service.'
  };

  let mode = '';
  try {
    mode = String(new URLSearchParams(window.location.search).get('mode') || '').toLowerCase();
  } catch (err) {
    // No URLSearchParams: auth.js draws the view a moment later, as it always did.
    return;
  }
  if (mode !== 'signup' && mode !== 'register') return;

  document.documentElement.setAttribute('data-auth-view', 'signup');
  const title = document.getElementById('auth-title');
  const sub = document.getElementById('auth-sub');
  if (title) title.textContent = SIGNUP_COPY.title;
  if (sub) sub.textContent = SIGNUP_COPY.sub;
})();
