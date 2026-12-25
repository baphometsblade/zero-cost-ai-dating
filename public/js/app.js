/* ==========================================================================
   Zero Cost AI Dating — application shell
   The chrome every page shares: theme application, the top nav and the bottom
   tab bar, the toast host, the sign-out control and the unread badge poll.
   It is also the page script for the landing page, which it enhances once the
   auth state is known (demo CTA, "Open the app", live mode notice).
   Exposes: ZC.app.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // Tolerate being loaded twice — the first copy wins.
  if (ZC.app && typeof ZC.app.init === 'function') return;

  // utils.js is loaded before this file on every page; without it there is no
  // shell to build, and saying so beats throwing halfway through a render.
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] app.js needs js/utils.js to be loaded first.');
    return;
  }

  const el = ZC.util.el;
  const $ = ZC.util.$;
  const $$ = ZC.util.$$;

  /* ------------------------------------------------------------------------
     1. Constants and link resolution
     ------------------------------------------------------------------------ */

  const THEME_KEY = 'zc.theme';
  const THEMES = { system: 1, light: 1, dark: 1 };

  const PAGES = {
    swipe: 1, auth: 1, dashboard: 1, profile: 1,
    matches: 1, settings: 1, subscription: 1, '404': 1
  };

  // The signed-in navigation, shared by the top bar and the bottom tab bar.
  // `badgeLabel` is the noun screen readers hear when a count is present.
  const NAV_ITEMS = [
    { key: 'dashboard', href: 'dashboard.html', label: 'Discover', icon: '🔥', badgeLabel: 'new likes' },
    { key: 'matches', href: 'matches.html', label: 'Matches', icon: '💬', badgeLabel: 'unread' },
    { key: 'profile', href: 'profile.html', label: 'Profile', icon: '🙂', badgeLabel: '' },
    { key: 'settings', href: 'settings.html', label: 'Settings', icon: '⚙️', badgeLabel: '' },
    { key: 'companions', href: 'companions.html', label: 'Companions', icon: '👋', badgeLabel: '' }
  ];

  // Links are resolved against the folder this script was served from, so the
  // nav keeps working from a sub-directory deploy.
  const SELF_SRC = (document.currentScript && document.currentScript.src) || '';
  const SELF_RE = /js\/app\.js(?:[?#].*)?$/;
  const BASE = SELF_RE.test(SELF_SRC) ? SELF_SRC.replace(SELF_RE, '') : '';

  /**
   * Turn an app-relative path into one that resolves from any URL.
   * @param {string} path e.g. 'dashboard.html'
   * @returns {string}
   */
  function url(path) {
    return BASE + String(path === null || path === undefined ? '' : path);
  }

  /* ------------------------------------------------------------------------
     2. Page identity and auth helpers
     ------------------------------------------------------------------------ */

  /**
   * Which page is being shown, derived from the URL. Works with and without
   * the `.html` extension (Hosting ships `cleanUrls`). Anything unrecognised
   * is the not-found page.
   * @returns {'swipe'|'auth'|'dashboard'|'profile'|'matches'|'settings'|'subscription'|'404'}
   */
  function currentPage() {
    let name = '';
    try {
      name = (window.location.pathname || '').split('/').pop() || '';
    } catch (err) {
      name = '';
    }
    name = name.replace(/\.html?$/i, '').toLowerCase();
    if (!name) return 'swipe';
    return PAGES[name] ? name : '404';
  }

  /**
   * The signed-in user document, when auth.js has one.
   * @returns {Object|null} UserDoc-ish object or null
   */
  function signedInDoc() {
    if (!ZC.auth) return null;
    if (ZC.auth.doc && ZC.auth.doc.uid) return ZC.auth.doc;
    if (ZC.auth.current && ZC.auth.current.uid) return ZC.auth.current;
    return null;
  }

  /** True when this user's plan may see who liked them. */
  function planSeesLikes(doc) {
    return !!(ZC.config && ZC.config.planAllows(doc, 'seeLikedYou'));
  }

  /* ------------------------------------------------------------------------
     3. Theme
     ------------------------------------------------------------------------ */

  /**
   * Read the last theme the user chose. Storage may be unavailable (private
   * mode, file:// origins) — that is not an error, it just means "system".
   * @returns {'system'|'light'|'dark'|null}
   */
  function readStoredTheme() {
    try {
      const value = window.localStorage.getItem(THEME_KEY);
      return THEMES[value] ? value : null;
    } catch (err) {
      return null;
    }
  }

  /**
   * Apply a theme preference to the document and remember it.
   * 'system' removes the attribute so the CSS falls back to
   * `prefers-color-scheme`; 'light'/'dark' always win over it.
   * @param {'system'|'light'|'dark'} pref requested theme
   * @returns {'system'|'light'|'dark'} the theme actually applied
   */
  function applyTheme(pref) {
    const value = THEMES[pref] ? pref : 'system';
    const root = document.documentElement;
    if (value === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', value);
    try {
      window.localStorage.setItem(THEME_KEY, value);
    } catch (err) {
      // Storage off: the theme still applies, it just will not survive a reload.
    }
    return value;
  }

  // Not before the first paint: this file runs at the end of the body, and the
  // browser paints the parsed body without waiting for it. This line used to
  // claim otherwise, and with dark chosen on a light OS, settings painted light
  // at 52ms and turned dark here at 123ms. js/theme-boot.js sets the stored
  // theme from <head> now, so this applies what is already showing — and it is
  // still the one place that normalises the stored value and writes it back.
  applyTheme(readStoredTheme() || 'system');

  /* ------------------------------------------------------------------------
     4. Navigation
     ------------------------------------------------------------------------ */

  /**
   * A nav item's badge slot, which follows its label: the count drawn as a
   * number, hidden from a screen reader, and the count in words for one.
   * setBadge fills both.
   *
   * The words used to be an aria-label on the link, "Matches, 1 unread". That
   * replaced the link's text, so its name no longer held what it shows,
   * "Matches 1": WCAG 2.5.3, Label in Name, and axe's
   * label-content-name-mismatch on every signed-in page while anything was
   * unread. Named from its own content, the link's name starts with the
   * label it shows. The space keeps the label and the number two words for
   * anything that reads the visible text off the DOM, which otherwise runs
   * them together into "Matches1"; a flex container does not draw it. The
   * words go last: put between the label and the space, they made the space
   * a flex item of its own, and the header link's gap before its badge
   * doubled.
   * @param {Object} item entry from NAV_ITEMS, with a badgeLabel
   * @returns {Array<Node|string>}
   */
  function badgeSlot(item) {
    return [
      ' ',
      el('span', {
        class: 'nav-badge',
        dataset: { badge: item.key, badgeLabel: item.badgeLabel },
        attrs: { 'aria-hidden': 'true' }
      }),
      el('span', { class: 'sr-only', dataset: { badgeSaid: item.key } })
    ];
  }

  /**
   * One desktop nav link, with an optional badge slot.
   * @param {Object} item entry from NAV_ITEMS
   * @param {string} active key of the current page
   * @returns {HTMLElement}
   */
  function navLink(item, active) {
    const link = el('a', {
      class: 'nav-link' + (item.key === active ? ' is-active' : ''),
      attrs: { href: url(item.href) }
    }, [item.label, item.badgeLabel ? badgeSlot(item) : null]);
    if (item.key === active) link.setAttribute('aria-current', 'page');
    return link;
  }

  /**
   * One bottom tab-bar item: icon, label and an optional badge.
   * @param {Object} item entry from NAV_ITEMS
   * @param {string} active key of the current page
   * @returns {HTMLElement}
   */
  function tabItem(item, active) {
    const tab = el('a', {
      class: 'tabbar-item' + (item.key === active ? ' is-active' : ''),
      attrs: { href: url(item.href) }
    }, [
      el('span', { class: 'tabbar-icon', text: item.icon, attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'tabbar-label', text: item.label }),
      item.badgeLabel ? badgeSlot(item) : null
    ]);
    if (item.key === active) tab.setAttribute('aria-current', 'page');
    return tab;
  }

  /**
   * The sticky top bar. Signed-in visitors get the app links plus sign-out;
   * guests get a single always-visible "Sign in" button (the desktop
   * `.nav-links` row is hidden on phones, so guests must not depend on it);
   * and while the auth state is not yet known, there is only the brand.
   * @param {string} active key of the current page
   * @param {boolean} signedIn whether someone is signed in
   * @param {boolean} [unknown] true while it is not yet known whether anyone is signed in
   * @returns {HTMLElement}
   */
  function buildNav(active, signedIn, unknown) {
    const brand = el('a', {
      class: 'nav-brand',
      attrs: { href: url(signedIn ? 'dashboard.html' : 'swipe.html') }
    }, ['Zero Cost Dating']);

    let right;
    if (unknown) {
      right = null;
    } else if (signedIn) {
      right = el('nav', { class: 'nav-links', attrs: { 'aria-label': 'Primary' } }, [
        NAV_ITEMS.map(function (item) { return navLink(item, active); }),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          attrs: { type: 'button', 'data-signout': '' },
          text: 'Sign out'
        })
      ]);
    } else {
      right = el('div', { class: 'row' }, [
        el('a', { class: 'btn btn-primary btn-sm', attrs: { href: url('auth.html') } }, ['Sign in'])
      ]);
    }

    return el('header', {
      class: 'nav',
      dataset: { zcNav: '' },
      attrs: { role: 'banner' }
    }, [el('div', { class: 'nav-inner' }, right ? [brand, right] : [brand])]);
  }

  /**
   * The fixed bottom tab bar — the primary navigation on phones.
   * @param {string} active key of the current page
   * @returns {HTMLElement}
   */
  function buildTabbar(active) {
    return el('nav', {
      class: 'tabbar',
      dataset: { zcTabbar: '' },
      attrs: { 'aria-label': 'Sections' }
    }, NAV_ITEMS.map(function (item) { return tabItem(item, active); }));
  }

  // The header and tab bar the last mount put on the page, and what they were
  // drawn for (see mountNav).
  let mounted = null;

  /**
   * Render (or re-render) the shared navigation. The header goes into the
   * page's `[data-nav]` slot when there is one, otherwise at the top of the
   * body; the tab bar is always a direct child of the body because it is
   * position-fixed. Calling this again replaces what was there, unless that
   * is what it would draw again.
   * @param {string} [activeKey] page key to mark active; defaults to currentPage()
   * @returns {HTMLElement|null} the mounted header, or null before the body exists
   */
  function mountNav(activeKey) {
    if (!document.body) return null;
    const active = activeKey || currentPage();
    const signedIn = !!signedInDoc();
    // Nobody signed in YET is not nobody signed in. Firebase restores a
    // session asynchronously, the persisted credential and then users/{uid},
    // and the first mount, made once the document is parsed, usually comes
    // before that is done. It drew the guest's "Sign in" and no tab bar then,
    // on a signed-in visitor's page, until the restore finished and
    // applyAuthState drew it again (e2e/specs/10-firebase.e2e.js holds
    // Firestore back so that the first mount always comes first, and records
    // each header the page shows). So until the first auth state is heard,
    // the header is the brand alone. A demo session is known before the
    // first mount, and on a demo page with nobody signed in the guest's
    // header replaces this one before the next frame is drawn.
    const unknown = !signedIn && !authHeard;

    // What the last mount drew, still on the page and the same as this would
    // draw: kept. applyAuthState mounts on every auth change, and some change
    // nothing shown here, such as the copy of the account that another tab's
    // accountChanged() has this one re-read. Drawn again, the header and the
    // tab bar took the keyboard focus off a link in either of them and left
    // it on <body>, so Enter no longer followed the link. They are built from
    // these three values alone, and setBadge keeps the counts on the ones
    // already there.
    const drawn = active + '|' + signedIn + '|' + unknown;
    if (mounted && mounted.drawn === drawn && mounted.header.isConnected &&
        (!mounted.tabbar || mounted.tabbar.isConnected)) {
      return mounted.header;
    }

    // Drop anything a previous mount left behind.
    $$('[data-zc-nav], [data-zc-tabbar]').forEach(function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });

    const header = buildNav(active, signedIn, unknown);
    const slot = $('[data-nav]');
    if (slot) {
      while (slot.firstChild) slot.removeChild(slot.firstChild);
      slot.appendChild(header);
    } else {
      document.body.insertBefore(header, document.body.firstChild);
    }

    // Only signed-in pages need the tab bar — and the room it takes up.
    let tabbar = null;
    if (signedIn) {
      tabbar = buildTabbar(active);
      document.body.appendChild(tabbar);
      document.body.classList.add('has-tabbar');
    } else {
      document.body.classList.remove('has-tabbar');
    }
    mounted = { drawn: drawn, header: header, tabbar: tabbar };

    // Re-paint the counts we already know about onto the fresh markup.
    setBadge('matches', lastCounts.matches);
    setBadge('dashboard', lastCounts.dashboard);
    return header;
  }

  /* ------------------------------------------------------------------------
     5. Badges and the unread poll
     ------------------------------------------------------------------------ */

  const lastCounts = { matches: 0, dashboard: 0 };

  /**
   * Write one count onto every badge slot with that key: the number drawn,
   * and the same count in words beside it for a screen reader (a bare number
   * tells one nothing). The words use the number as drawn, "99+" included,
   * so the link's name keeps holding everything the link shows.
   * @param {string} key nav key, e.g. 'matches'
   * @param {number} count items to announce
   * @returns {void}
   */
  function setBadge(key, count) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    lastCounts[key] = n;
    const shown = n > 0 ? (n > 99 ? '99+' : String(n)) : '';
    $$('[data-badge="' + key + '"]').forEach(function (node) {
      node.textContent = shown;
      const said = node.parentNode && node.parentNode.querySelector('[data-badge-said="' + key + '"]');
      if (said) said.textContent = shown ? ', ' + shown + ' ' + (node.dataset.badgeLabel || 'new') : '';
    });
  }

  /**
   * Update the nav counters. Unread messages land on Matches; likes waiting
   * for an answer land on Discover, because that is where you answer them.
   * The likes count is everyone waiting, with block lists the only filter: in
   * firebase mode it is kept without reading any liker's profile, so it has
   * nothing to apply the deck's filters to, and the demo adapter counts the
   * same way. So it includes likers the deck will not show; the who-liked-you
   * panel on the matches page lists the same people and says which they are.
   * @param {{matches?:number, unread?:number, likes?:number, dashboard?:number}} counts
   * @returns {{matches:number, dashboard:number}} the counts now displayed
   */
  function badge(counts) {
    const c = counts || {};
    if (c.unread !== undefined) setBadge('matches', c.unread);
    if (c.matches !== undefined) setBadge('matches', c.matches);
    if (c.likes !== undefined) setBadge('dashboard', c.likes);
    if (c.dashboard !== undefined) setBadge('dashboard', c.dashboard);
    return { matches: lastCounts.matches, dashboard: lastCounts.dashboard };
  }

  let matchStop = null;
  let likeStop = null;
  let badgeUid = null;
  let badgeWarned = false;

  /**
   * Repaint the badges from a live subscription rather than a timer.
   *
   * This was a 20-second poll that re-read every match *and a profile for each
   * of them* — plus, on the premium plan, every inbound like and a profile for
   * each of those — whether or not anything had changed. Bounded by the size of
   * a social graph, and spent again every twenty seconds for as long as a tab
   * stayed open, against a Spark quota of 50,000 document reads a day.
   *
   * A snapshot listener bills the documents it first delivers and then only the
   * ones that change, so an open tab now costs nothing while nothing happens.
   * The rows carry no profiles either: a badge draws a number, and loading a
   * name to count it was waste on top of waste.
   *
   * Idempotent, and safe to call again — `subscription.js` does exactly that
   * when the plan changes, which is when the likes subscription has to start or
   * stop.
   * @returns {void}
   */
  function syncBadgeListeners() {
    const me = signedInDoc();
    if (!me || !me.uid || !ZC.store || typeof ZC.store.listenMatches !== 'function') return;

    // Settings' "In-app notifications" switch, and these counts are what it
    // turns off. It used to be stored and read by nothing, so off changed
    // nothing. Off holds no subscription either, rather than paying reads for
    // counts nobody is shown. Turning it back on subscribes again: Settings
    // saves through ZC.auth.refresh(), whose change event calls back in here,
    // and tells this browser's other tabs to do the same (accountChanged).
    if (me.preferences && me.preferences.notifications === false) {
      stopBadgePolling();
      badge({ matches: 0, likes: 0 });
      return;
    }

    // A subscription belongs to one account. Signing out always tears these
    // down, so a different uid here means something changed the session without
    // that — and a live subscription to the previous account's matches would
    // keep painting their unread count over this one's.
    if (badgeUid && badgeUid !== me.uid) stopBadgePolling();
    badgeUid = me.uid;

    if (!matchStop) {
      matchStop = ZC.store.listenMatches(me.uid, function (rows) {
        try {
          let unread = 0;
          (Array.isArray(rows) ? rows : []).forEach(function (row) {
            unread += Math.max(0, Number(row && row.unread) || 0);
          });
          badge({ matches: unread });
        } catch (err) {
          warnOnce(err);
        }
      }, function (err) {
        // Third argument, and it was missing. When the shared stream dies the
        // store clears its subscribers and deletes the record, which leaves
        // `matchStop` holding a live-looking handle to a stream that is gone —
        // and the `if (!matchStop)` above then refuses every re-subscription for
        // the life of the page. The badge sat on a stale number with nothing
        // said. `matches.js` releases its own handle for exactly this reason;
        // this shares the same record and did not.
        matchStop = null;
        warnOnce(err);
      });
    }

    const wantsLikes = planSeesLikes(me) && typeof ZC.store.listenLikesReceived === 'function';
    if (wantsLikes && !likeStop) {
      likeStop = ZC.store.listenLikesReceived(me.uid, function (count) {
        try {
          badge({ likes: Math.max(0, Number(count) || 0) });
        } catch (err) {
          warnOnce(err);
        }
      }, function (err) {
        // The matches badge above lost this exact defect a round ago and its
        // sibling kept it: with no third argument the store could not say the
        // stream had died, `likeStop` went on holding a dead handle, and
        // `if (!likeStop)` refused every re-subscription for the life of the
        // page. Letting go is what lets focus, visibility and pageshow — which
        // all call back into here — bring it back.
        likeStop = null;
        warnOnce(err);
      });
    } else if (!wantsLikes && likeStop) {
      // Dropped back to Free: stop paying for the subscription and clear the
      // number, rather than leaving a count the plan no longer entitles them to.
      likeStop();
      likeStop = null;
      badge({ likes: 0 });
    }
  }

  /** One warning per session — a background subscription must not spam a console. */
  function warnOnce(err) {
    if (badgeWarned) return;
    badgeWarned = true;
    console.warn('[zc] A badge could not update:', err);
  }

  /** Start the badge subscriptions (idempotent). */
  function startBadgePolling() {
    syncBadgeListeners();
  }

  /** Drop them — used the moment the session ends. */
  function stopBadgePolling() {
    if (typeof matchStop === 'function') matchStop();
    if (typeof likeStop === 'function') likeStop();
    matchStop = null;
    likeStop = null;
    badgeUid = null;
  }

  /* The other tabs of this browser. Each keeps its own copy of the account's
     document in ZC.auth.doc, and only the tab that saves a change re-reads
     its copy. So Settings switching in-app notifications off emptied the
     badge in its own tab, and every other open tab of the account went on
     showing the count and updating it, on focus too, because
     syncBadgeListeners re-checks the same stale copy there. A save the rest
     of the browser has to follow calls accountChanged(). The other tabs hear
     it as a `storage` event, which the tab that writes does not get, and
     re-read the document: one read of users/{uid} in each of them per
     change, and nothing on focus. Another device cannot hear it, and takes
     the change up on its next page load. The key holds the account's uid and
     is removed as soon as it is written, so nothing is left in storage; the
     event the write raises in the other tabs carries the uid all the same,
     and since every write starts from an empty key, every one raises it. */
  const ACCOUNT_CHANGED_KEY = 'zc.accountChanged';

  /**
   * Tell this browser's other tabs that the signed-in account's document has
   * changed, so they re-read it. Best-effort: storage that refuses the write
   * leaves them as they are until their next page load.
   * @returns {void}
   */
  function accountChanged() {
    const me = signedInDoc();
    if (!me || !me.uid) return;
    try {
      window.localStorage.setItem(ACCOUNT_CHANGED_KEY, me.uid);
      window.localStorage.removeItem(ACCOUNT_CHANGED_KEY);
    } catch (err) {
      // Blocked site data or a full quota refuses the write, and nothing here
      // may surface.
    }
  }

  /**
   * Another tab changed this account's document: re-read it. ZC.auth.refresh()
   * announces the new copy, and applyAuthState, which hears it, runs the badge
   * sync again from that copy.
   * @param {StorageEvent} event a change another tab made to storage
   * @returns {void}
   */
  function onAccountChanged(event) {
    if (event.key !== ACCOUNT_CHANGED_KEY || !event.newValue) return;
    const me = signedInDoc();
    if (!me || me.uid !== event.newValue || !ZC.auth || typeof ZC.auth.refresh !== 'function') return;
    // refresh() catches its own failures and keeps the copy it had.
    ZC.auth.refresh();
  }

  /* ------------------------------------------------------------------------
     6. Sign out
     ------------------------------------------------------------------------ */

  /**
   * End the session and go back to the landing page. Any element carrying
   * `data-signout` triggers this, wherever it lives on the page.
   * @param {HTMLElement} [button] control to show a busy state on
   * @returns {Promise<void>}
   */
  async function signOut(button) {
    if (!ZC.auth || typeof ZC.auth.signOut !== 'function') {
      if (ZC.ui) ZC.ui.toast('Sign-out is not available on this page.', 'warn');
      return;
    }
    if (button && ZC.ui) ZC.ui.setBusy(button, true, 'Signing out…');
    try {
      // The RESULT, not just the settling. `ZC.auth.signOut` catches a backend
      // failure and RESOLVES with `{ok: false, error}` — it does not reject — so
      // ignoring the return value made the `catch` below unreachable and a failed
      // sign-out indistinguishable from a successful one. The user pressed Sign
      // out, saw nothing wrong, and landed on the landing page with the Firebase
      // credential still persisted; the next document's `onAuthStateChanged`
      // restored the session and showed them signed in again.
      //
      // `settings.js` awaits the same call inside account deletion and only
      // warns, which is right there and wrong here: by that point the account and
      // its credential are already gone, so a lingering local session resolves to
      // nobody. Here the credential is the thing that survived.
      const result = await ZC.auth.signOut();
      if (result && result.ok === false) {
        if (button && ZC.ui) ZC.ui.setBusy(button, false);
        if (ZC.ui) ZC.ui.toast(result.error || 'Could not sign out. Please try again.', 'error');
        return;
      }
      stopBadgePolling();
      // Said the way auth.js's guards say it (see `leaveTo` there): a page
      // asking before it is left — matches.js, with a message still sending —
      // asks for the person, and the account it would be asking for has just
      // signed out, so the question would only stop the way out.
      window.dispatchEvent(new Event('zc:leaving'));
      window.location.href = url('swipe.html');
    } catch (err) {
      if (button && ZC.ui) ZC.ui.setBusy(button, false);
      if (ZC.ui) ZC.ui.toast('Could not sign out. Please try again.', 'error');
      console.warn('[zc] sign-out failed:', err);
    }
  }

  let signOutWired = false;

  /**
   * Delegate clicks, and the repeats of a held Enter, once, so re-mounting the
   * nav never stacks handlers.
   */
  function wireSignOut() {
    if (signOutWired) return;
    signOutWired = true;
    document.addEventListener('click', function (event) {
      const target = event.target;
      const trigger = target && target.closest ? target.closest('[data-signout]') : null;
      if (!trigger) return;
      event.preventDefault();
      signOut(trigger);
    });
    // One press, one sign-out. Holding a key makes the operating system send
    // its keydown again, many times a second, with `repeat` set, and Chromium
    // clicks a focused button again on every repeated Enter. A dialog gives
    // the focus back to what had it as it opened, so the repeats of an Enter
    // held on a dialog pressed Sign out when that was it. Measured on the
    // matches page at 1280x800, with a held report's offer to block opening
    // while the focus was on the header's Sign out and a reply waited in
    // somebody else's conversation: an Enter held on the offer, or on its
    // confirmation's "Block and unmatch", signed the reader out and left for
    // the landing page, and the reply went with the page. setBusy swallows the
    // repeats on a Sign out once it has been pressed (utils.js); these came
    // before it was. The repeats are swallowed, as the deck swallows them.
    document.addEventListener('keydown', function (event) {
      if (!event.repeat || event.key !== 'Enter') return;
      const target = event.target;
      if (target && target.closest && target.closest('[data-signout]')) event.preventDefault();
    });
  }

  /* ------------------------------------------------------------------------
     7. Landing page
     ------------------------------------------------------------------------ */

  /**
   * One honest sentence about where this session's data actually lives.
   * @returns {string}
   */
  function modeNote() {
    if (ZC.config && ZC.config.mode === 'firebase') {
      const project = (ZC.config.firebase && ZC.config.firebase.projectId) || 'your project';
      return 'Connected to the Firebase project “' + project + '”. Matching still runs entirely in your browser.';
    }
    return 'Running in demo mode: your swipes, matches and messages stay in this browser, alongside 32 sample profiles.';
  }

  /**
   * Start the bundled demo session and go straight to the deck.
   * @param {Event} event click on the demo CTA
   * @returns {Promise<void>}
   */
  async function startDemo(event) {
    event.preventDefault();
    const button = event.currentTarget;
    if (!ZC.auth || typeof ZC.auth.signInAsDemoUser !== 'function') {
      if (ZC.ui) ZC.ui.toast('The demo account is only available in demo mode.', 'warn');
      return;
    }
    if (ZC.ui) ZC.ui.setBusy(button, true, 'Opening the demo…');
    try {
      const result = await ZC.auth.signInAsDemoUser();
      if (result && result.ok === false) throw new Error(result.error || 'demo sign-in refused');
      window.location.href = url('dashboard.html');
    } catch (err) {
      if (ZC.ui) ZC.ui.setBusy(button, false);
      if (ZC.ui) ZC.ui.toast('Could not start the demo. Please try again.', 'error');
      console.warn('[zc] demo sign-in failed:', err);
    }
  }

  /**
   * Bring the static landing markup to life: swap the primary CTA once you are
   * signed in, reveal the demo button only in demo mode, fill in the score
   * ring and the version, and state the active mode.
   * @param {Object|null} [doc] the signed-in user, when known
   * @returns {void}
   */
  function decorateLanding(doc) {
    const signedIn = !!(doc && doc.uid) || !!signedInDoc();

    // Primary call to action.
    const primary = $('[data-cta="primary"]');
    if (primary) {
      primary.textContent = signedIn ? 'Open the app' : 'Create your free account';
      primary.setAttribute('href', url(signedIn ? 'dashboard.html' : 'auth.html?mode=signup'));
    }

    // "Sign in" is noise once you already are.
    const secondary = $('[data-cta="secondary"]');
    if (secondary) {
      secondary.classList.toggle('hidden', signedIn);
      secondary.setAttribute('href', url('auth.html'));
    }

    // The demo button exists only where a demo session is possible.
    const demo = $('[data-cta="demo"]');
    if (demo) {
      const demoReady = !!(ZC.config && ZC.config.mode === 'demo') &&
        !!(ZC.auth && typeof ZC.auth.signInAsDemoUser === 'function');
      demo.classList.toggle('hidden', !demoReady || signedIn);
      if (demoReady && !demo.dataset.wired) {
        demo.dataset.wired = '1';
        demo.addEventListener('click', startDemo);
      }
    }

    // Honest status line + build version.
    const note = $('[data-mode-note]');
    if (note) note.textContent = modeNote();
    $$('[data-app-version]').forEach(function (node) {
      node.textContent = ZC.config && ZC.config.version ? 'v' + ZC.config.version : '';
    });

    // The illustrative compatibility ring is driven by a custom property,
    // which CSP lets us set from script but not from a style attribute.
    $$('.match-score-ring[data-pct]').forEach(function (ring) {
      ring.style.setProperty('--pct', String(ZC.util.clamp(ring.dataset.pct, 0, 100)));
    });
  }

  /* ------------------------------------------------------------------------
     8. Readiness and boot
     ------------------------------------------------------------------------ */

  /** Resolves once the DOM is parsed. */
  function domReady() {
    return new Promise(function (resolve) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { resolve(); }, { once: true });
      } else {
        resolve();
      }
    });
  }

  // DOM first, then the first auth state. A page without auth.js (404) simply
  // resolves with null.
  const readyPromise = domReady().then(function () {
    if (ZC.auth && ZC.auth.ready && typeof ZC.auth.ready.then === 'function') {
      return ZC.auth.ready.then(function (doc) { return doc || null; }, function () { return null; });
    }
    return null;
  });

  /**
   * Run a callback once the DOM is parsed and the auth state has settled.
   * The callback receives the signed-in UserDoc, or null.
   * @param {Function} fn callback
   * @returns {Promise<void>}
   */
  function onReady(fn) {
    return readyPromise.then(function (doc) {
      if (typeof fn !== 'function') return;
      try {
        return fn(doc);
      } catch (err) {
        console.error('[zc] page setup failed:', err);
        if (ZC.ui) ZC.ui.toast('Something went wrong loading this page.', 'error');
        return undefined;
      }
    });
  }

  /**
   * Say that the page is waiting for the connection, for as long as `pending`
   * has not settled and the browser says it is offline.
   *
   * Two kinds of page wait for it. Opened with no connection in Firebase
   * mode, a page cannot read the profile, and requireProfile waits for the
   * read that coming back online starts (auth.js): the deck and the
   * conversation list showed their loading skeletons all that time with
   * nothing to say why. And a page in use can hold a write: a report sent
   * from a conversation with no connection is held by the SDK until the
   * server takes it (reportUser in matches.js). Demo mode keeps everything in
   * this browser, so nothing there waits for a connection, and nothing is
   * said.
   *
   * Without `place`, for a page that is loading, the notice goes in the toast
   * host, the live region the shell mounts when the page starts, and carries
   * role=status, as a toast that is not an error does. Unlike a toast it has
   * no timer, and a click does not dismiss it: it says how things stand, and
   * stays for as long as they do. That is right over a loading skeleton,
   * where there is nothing to press, and wrong over a page in use: a held
   * report said that way sat on a phone's composer for as long as the
   * connection was gone, so the box and Send could not be pressed (sayHeld
   * in matches.js has what was measured).
   *
   * So a caller on a page in use passes `place`. The notice is then an inline
   * one (.notice, with no role), and `place` is called with it each time it
   * is shown, to put it in the page, where it takes room of its own rather
   * than covering anything, and to say it. Its page may move it about, so it
   * has no role of its own, and `place` has to say it in a live region that
   * is rendered wherever the notice lands. matches.js's sayHeld puts it above
   * the composer of the open conversation, or at the top of the list, and
   * says it in the page's status line.
   *
   * Either way the notice goes when the browser says it is back online, comes
   * back if the connection goes again while `pending` still waits, and goes
   * for good once `pending` settles, whichever way.
   * @param {Promise} pending what the page is waiting on
   * @param {string} message what to say while it waits
   * @param {Function} [place] for a page in use: called with the notice each
   *   time it is shown, to put it in the page and say it, instead of the
   *   toast host
   * @returns {Promise} `pending` itself
   */
  function whileOffline(pending, message, place) {
    const inPage = typeof place === 'function';
    if (!ZC.store || ZC.store.mode !== 'firebase' ||
      (!inPage && (!ZC.ui || typeof ZC.ui.mountToastHost !== 'function'))) {
      return pending;
    }
    let notice = null;
    const show = function () {
      if (notice || !window.navigator || window.navigator.onLine !== false) return;
      if (inPage) {
        notice = el('div', { class: 'notice notice-warn', text: message });
        place(notice);
        return;
      }
      notice = el('div', { class: 'toast toast-warn', text: message, attrs: { role: 'status' } });
      ZC.ui.mountToastHost().appendChild(notice);
    };
    const hide = function () {
      if (notice && notice.parentNode) notice.parentNode.removeChild(notice);
      notice = null;
    };
    const settle = function () {
      window.removeEventListener('offline', show);
      window.removeEventListener('online', hide);
      hide();
    };
    window.addEventListener('offline', show);
    window.addEventListener('online', hide);
    show();
    Promise.resolve(pending).then(settle, settle);
    return pending;
  }

  /** Record that this account is around, without ever blocking the UI. */
  function touchActive(uid) {
    if (!ZC.store || typeof ZC.store.touchActive !== 'function') return;
    try {
      const result = ZC.store.touchActive(uid);
      if (result && typeof result.catch === 'function') {
        result.catch(function () { /* presence is best-effort */ });
      }
    } catch (err) {
      // Presence is decoration; a failure here must never surface.
    }
  }

  /**
   * Finish any match check this device started and never got an answer to.
   *
   * Same shape as `touchActive` above, and for the same reason: it must never
   * block the UI and must never surface. With nothing owed it costs no reads and
   * no round trips, so running it on every page is free for everyone who has
   * never lost a check — and the page that swipes is not the page that shows the
   * conversation, so there is nowhere better to put it.
   * @param {string} uid the signed-in account
   * @returns {void}
   */
  function reconcileMatches(uid) {
    if (!ZC.store || typeof ZC.store.reconcileMatches !== 'function') return;
    try {
      const result = ZC.store.reconcileMatches(uid);
      if (result && typeof result.catch === 'function') {
        result.catch(function () { /* the note stays; the next load tries again */ });
      }
    } catch (err) {
      // A repair that cannot run is the state this started in, not a new failure.
    }
  }

  /**
   * Apply everything that depends on who is signed in. Safe to call again on
   * every auth change.
   * @param {Object|null} doc UserDoc or null
   * @returns {void}
   */
  function applyAuthState(doc) {
    authHeard = true;
    const page = currentPage();
    mountNav(page);
    const preferred = doc && doc.preferences && doc.preferences.theme;
    applyTheme(preferred || readStoredTheme() || 'system');
    if (page === 'swipe') decorateLanding(doc);

    if (doc && doc.uid) {
      touchActive(doc.uid);
      reconcileMatches(doc.uid);
      startBadgePolling();
    } else {
      stopBadgePolling();
      badge({ matches: 0, likes: 0 });
    }
  }

  let initialised = false;

  // Set by the first applyAuthState: the readiness promise or an auth change,
  // whichever comes first, is the first time anyone knows who is signed in.
  let authHeard = false;

  /**
   * Register the service worker (network-first static cache; makes demo mode
   * work offline and the app installable). Best-effort: registration failing —
   * unsupported browser, insecure origin, file:// — is silent and harmless.
   * @returns {void}
   */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      navigator.serviceWorker.register('sw.js').catch(function (err) {
        console.info('[zc] Service worker not registered:', err && err.message);
      });
    } catch (err) {
      console.info('[zc] Service worker not registered:', err && err.message);
    }
  }

  /**
   * Build the shell. Runs automatically once the DOM is parsed (at once, as
   * loader.js runs this file after DOMContentLoaded) and is idempotent, so a
   * page script may call it early without side effects.
   * @returns {Promise<Object|null>} resolves with the signed-in UserDoc or null
   */
  function init() {
    if (initialised) return readyPromise;
    initialised = true;

    if (ZC.ui && typeof ZC.ui.mountToastHost === 'function') ZC.ui.mountToastHost();
    wireSignOut();
    registerServiceWorker();

    const page = currentPage();
    mountNav(page);
    // Paint the parts of the landing page that do not depend on auth.
    if (page === 'swipe') decorateLanding(null);

    readyPromise.then(function (doc) { applyAuthState(doc); });

    // Follow later sign-ins and sign-outs.
    if (ZC.auth && typeof ZC.auth.onChange === 'function') {
      ZC.auth.onChange(function (doc) { applyAuthState(doc || null); });
    }
    return readyPromise;
  }

  /* ------------------------------------------------------------------------
     9. Publish
     ------------------------------------------------------------------------ */

  ZC.app = {
    init: init,
    mountNav: mountNav,
    applyTheme: applyTheme,
    currentPage: currentPage,
    onReady: onReady,
    whileOffline: whileOffline,
    badge: badge,
    refreshBadges: syncBadgeListeners,
    accountChanged: accountChanged,
    url: url
  };

  // Releasing the badge handle on a stream death makes a retry possible; these
  // are what take it. `syncBadgeListeners` is idempotent — each branch is
  // guarded on its own handle being null, and it returns early when nobody is
  // signed in — so a page that is still fine does nothing here, and a page
  // whose stream died re-subscribes the moment it is looked at again. The
  // conversation list has recovered on focus since its own stream learned to
  // report a death; the badge beside it never did, because nothing called this
  // a second time.
  //
  // Registered OUTSIDE the readyState branch below, deliberately: loader.js
  // runs this file once the document is parsed, so on every page that branch
  // is the `else`, and listeners added inside the `loading` half would be
  // added on no page at all.
  window.addEventListener('focus', syncBadgeListeners);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') syncBadgeListeners();
  });
  window.addEventListener('pageshow', syncBadgeListeners);
  // And what another tab of this browser changed (see accountChanged).
  window.addEventListener('storage', onAccountChanged);

  // Boot as soon as the document is usable: loader.js runs this file once the
  // document is parsed, so that is at once. The `loading` half stands for a
  // page that names this file in a tag of its own.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); }, { once: true });
  } else {
    init();
  }
})();
