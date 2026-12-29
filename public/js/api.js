/* ==========================================================================
   Zero Cost AI Dating — talking to the server

   The companions, what they remember, the plans and the day's allowance are
   kept by the server (server/app.mjs), and this is the one place on the page
   that knows how to reach it. A visitor has no password: starting a chat gives
   this browser a random token, kept in localStorage and sent with every
   request. A private code from the account page brings the same chats to
   another device.

   ZC.api:
     call(path, options)   the raw Response, or null when no server answers
     ask(path, body)       the answer as an object with `ok` and `status` in it;
                           a GET without a body, a POST with one
     why(said)             a refused answer in a sentence
     start()               one tap: a new visitor. Answers as `ask` does
     take(token)           become the visitor this token belongs to
     leave()               forget the token on this browser
     known()               whether this browser has a token
     me()                  the last thing the server said about this visitor
     tab(name, key, value) what this tab keeps for this visitor, until it is
                           another one
     join(email, plan)     onto the waiting list. Answers as `ask` does
     count(name)           a step of the funnel, once a day from this browser
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;
  if (ZC.api) return;

  const TOKEN_KEY = 'zc.companion.token';
  const INVITE_KEY = 'zc.companion.invite';
  const COUNTED_KEY = 'zc.companion.counted';
  const WAITING_KEY = 'zc.companion.waiting';
  const TAB_KEY = 'zc.companion.tab';
  const TOKEN = /^[A-Z0-9]{40}$/;
  const PATIENCE_MS = 60000;
  const INVITE = /^[A-Z0-9]{8}$/;

  /** Storage can be switched off, in which case a visit lasts as long as the page. */
  const kept = {};
  function read(key) {
    try { return window.localStorage.getItem(key); } catch (err) { return kept[key] || null; }
  }
  function write(key, value) {
    kept[key] = value;
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (err) { /* `kept` has it for this page */ }
  }

  function token() {
    const value = read(TOKEN_KEY);
    return value && TOKEN.test(value) ? value : null;
  }

  // An invitation is a link to any page with ?i=CODE. It is kept until this
  // visitor starts, which may be on another page or another day.
  const invited = (new URLSearchParams(window.location.search).get('i') || '').toUpperCase();
  if (INVITE.test(invited) && !token()) write(INVITE_KEY, invited);

  let me = null;

  /**
   * Ask the server something.
   * @param {string} path starting with /api/
   * @param {{method?: string, body?: Object, headers?: Object, signal?: AbortSignal, patience?: number, cache?: string}} [options]
   *   `patience`: how many milliseconds to wait, when a minute is too few.
   *   `cache`: as fetch has it, for the few answers that may be kept
   * @returns {Promise<Response|null>} null when there is no server to answer: no
   *   connection, one that took the request and says nothing, or a host that
   *   serves these pages and nothing else
   */
  async function call(path, options) {
    const how = options || {};
    const headers = Object.assign({}, how.headers);
    const mine = token();
    if (mine) headers.authorization = 'Bearer ' + mine;
    if (how.body !== undefined) headers['content-type'] = 'application/json';
    let signal = how.signal;
    if (!signal) {
      const limit = new AbortController();
      setTimeout(function () { limit.abort(); }, how.patience || PATIENCE_MS);
      signal = limit.signal;
    }
    let res;
    try {
      res = await fetch(path, {
        method: how.method || (how.body === undefined ? 'GET' : 'POST'),
        headers: headers,
        body: how.body === undefined ? undefined : JSON.stringify(how.body),
        cache: how.cache || 'no-store',
        signal: signal
      });
    } catch (err) {
      return null;
    }
    // The server never answers with a page. A static host answers any address
    // it does not know with one.
    return /text\/html/i.test(res.headers.get('content-type') || '') ? null : res;
  }

  /**
   * The same, answered as plain data.
   * @param {string} path without the /api
   * @param {Object} [body] sent as a POST when given
   * @param {number} [patience] how many milliseconds to wait, when a minute is too long
   * @returns {Promise<Object>} what the server said, with `ok` and `status`
   */
  async function ask(path, body, patience) {
    // Longer than the server ever waits for anything. One that has taken the
    // request and says nothing is as good as not reached.
    const limit = new AbortController();
    const timer = setTimeout(function () { limit.abort(); }, patience || PATIENCE_MS);
    const how = body === undefined ? {} : { method: 'POST', body: body };
    let res = null;
    let said = null;
    try {
      res = await call('/api' + path, Object.assign(how, { signal: limit.signal }));
      said = res && await res.json();
    } catch (err) { /* below */ }
    clearTimeout(timer);
    if (!res || limit.signal.aborted) return { ok: false, status: 0, error: 'offline' };
    if (!said || typeof said !== 'object') return { ok: false, status: res.status, error: 'failed' };
    // A token the server does not know belongs to somebody who has been
    // deleted. Keeping it would refuse them for ever.
    if (res.status === 401 && said.error === 'who') { write(TOKEN_KEY, null); me = null; }
    if (said.me) me = said.me;
    return Object.assign({}, said, { ok: res.ok, status: res.status });
  }

  /**
   * Why a request was refused, for the person who made it.
   * @param {Object} said what `ask` answered
   * @returns {string}
   */
  function why(said) {
    // The one answer that brings its own words. What stands in front of the
    // server has messages too, and they are not written for the person reading.
    if (said.error === 'where' && typeof said.message === 'string' && said.message) return said.message;
    if (said.error === 'offline') return 'The server could not be reached. Check your connection and try again.';
    if (said.error === 'slow') return 'That is more than one person usually does in a day, so it has been paused until tomorrow.';
    if (said.error === 'who') return 'This browser is not signed in to any chats. Start one, or use your private code on the account page.';
    if (said.error === 'age') return 'Companions are for people aged 18 and over.';
    if (said.error === 'gone') return 'This chat was cleared while the reply was being written, so nothing from it was kept. Send it again to start over.';
    // A companion somebody made and then deleted, in another tab or on another device.
    if (said.error === 'with') return 'This companion no longer exists. It may have been deleted in another tab or on another device.';
    return 'Something went wrong on our side, and nothing was lost. Try again in a moment.';
  }

  /** What `tab` keeps, as it was last read or written: { of, and an object for each name }. */
  let held = null;

  /**
   * What this tab keeps for whoever this browser is: words that did not go,
   * the photos still owed. It is marked with the start of their token and
   * looked at again each time, because another tab can delete everything or
   * take a private code while this one is open, and what one person wrote is
   * not for the next. What was kept while this browser was nobody goes to
   * whoever starts here (`start`), and to nobody else.
   * @param {string} name which of them
   * @param {string} [key] with it, keep `value` under this, or nothing for null
   * @param {*} [value]
   * @returns {Object} all that is kept by that name
   */
  function tab(name, key, value) {
    const of = (token() || '').slice(0, 8);
    if (!held || held.of !== of) {
      let last = held;
      if (!last) { try { last = JSON.parse(window.sessionStorage.getItem(TAB_KEY)); } catch (err) { /* none kept */ } }
      if (last && last.of !== of) forget();
      held = last && last.of === of ? last : { of: of };
    }
    if (!held[name]) held[name] = {};
    if (key === undefined) return held[name];
    if (value === null) delete held[name][key];
    else held[name][key] = value;
    keepTab();
    return held[name];
  }
  function keepTab() {
    try { window.sessionStorage.setItem(TAB_KEY, JSON.stringify(held)); } catch (err) { /* `held` has it for this page */ }
  }
  // A page the browser had set aside whole, and gone back to, may have been
  // somebody else's: they gave their chats up on a page after it, or a private
  // code was used there. Nothing on it is for whoever is here now.
  let leaving = null;
  window.addEventListener('pagehide', function () { leaving = token(); });
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted || token() === leaving) return;
    document.body.replaceChildren();
    window.location.reload();
  });
  // The same person's: the pages after
  // it may have kept more, or sent what this one still holds. It goes into the
  // same objects, because a chat tells by them that it is still with the same
  // person (`show` in chat.js) and may keep what is half typed in it. For
  // somebody else's, `tab` starts afresh.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted || !held) return;
    let kept = null;
    try { kept = JSON.parse(window.sessionStorage.getItem(TAB_KEY)) || { of: held.of }; } catch (err) { return; /* `held` is all there is */ }
    if (kept.of !== held.of) { held = kept; return; }
    Object.keys(Object.assign({}, held, kept)).forEach(function (name) {
      if (name === 'of') return;
      if (!held[name]) held[name] = {};
      Object.keys(held[name]).forEach(function (key) { delete held[name][key]; });
      Object.assign(held[name], kept[name]);
    });
  });

  /** This browser is about to be somebody else, or nobody. */
  function forget() {
    held = null;
    try { window.sessionStorage.removeItem(TAB_KEY); } catch (err) { /* none kept */ }
  }

  async function start() {
    // Started in another tab since this page was drawn. A second one would
    // take the place of the first, and nothing could open the first again.
    if (token()) {
      const mine = await ask('/me');
      if (mine.status !== 401) return mine;
    }
    const said = await ask('/start', { adult: true, invite: read(INVITE_KEY) || undefined });
    if (said.ok && TOKEN.test(said.token || '')) {
      if (!token()) {
        tab('unsent');
        held.of = said.token.slice(0, 8);
        keepTab();
      }
      write(TOKEN_KEY, said.token);
      write(INVITE_KEY, null);
      claim();
    }
    return said;
  }

  function take(value) {
    if (!TOKEN.test(value)) return;
    forget();
    write(TOKEN_KEY, value);
    claim();
  }

  /* An email can join the waiting list before there is anybody here for it to
     belong to, and deleting everything would then leave it behind. So what was
     sent is kept, with a key only this browser and the server have seen, and
     sent once more when there is a token: that makes the entry theirs. */

  /** One for the page, so pressing again after a lost answer joins once. */
  let joinKey = null;

  /** What joined with no token and has not been claimed: { email, plan, key }, oldest first. */
  function early() {
    try {
      const list = JSON.parse(read(WAITING_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (err) { return []; }
  }
  function keepEarly(list) { write(WAITING_KEY, list.length ? JSON.stringify(list) : null); }

  async function join(email, plan) {
    if (token()) {
      const mine = await ask('/waitlist', { email: email, plan: plan });
      // The visitor this browser was has been deleted, and `ask` has forgotten
      // them. So it joins as a browser with nobody yet.
      if (mine.status !== 401) return mine;
    }
    joinKey = joinKey || Array.from(window.crypto.getRandomValues(new Uint8Array(20)), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    const entry = { email: email, plan: plan, key: joinKey };
    const said = await ask('/waitlist', entry);
    if (said.ok) keepEarly(early().concat(entry));
    return said;
  }

  async function claim() {
    while (token() && early().length) {
      const said = await ask('/waitlist', early()[0]);
      // Nobody took it, so it is kept for the next page to send, or for whoever
      // this browser is next. Only one that is wrong in itself is given up on.
      if (!said.ok && said.status !== 400) return;
      keepEarly(early().slice(1));
    }
  }

  /**
   * Count a step, once a day from this browser. Only the step's name is sent.
   * @param {string} name 'landing', 'browse', 'profile', 'plans' or 'offer'
   * @returns {void}
   */
  function count(name) {
    const today = new Date().toISOString().slice(0, 10);
    let had = {};
    try { had = JSON.parse(read(COUNTED_KEY) || '{}') || {}; } catch (err) { had = {}; }
    if (had[name] === today) return;
    had[name] = today;
    write(COUNTED_KEY, JSON.stringify(had));
    call('/api/event', { method: 'POST', body: { name: name } });
  }

  ZC.api = {
    call: call,
    ask: ask,
    why: why,
    start: start,
    take: take,
    join: join,
    leave: function () { forget(); write(TOKEN_KEY, null); me = null; },
    known: function () { return token() !== null; },
    me: function () { return me; },
    tab: tab,
    count: count
  };

  // Left from a page that was closed, or had no connection, before it was done.
  claim();
  // And what this tab kept for somebody this browser no longer is.
  tab('unsent');
})();
