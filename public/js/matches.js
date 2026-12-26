/* ==========================================================================
   Zero Cost AI Dating — matches and chat
   Two panes: every match you have on the left, the open conversation on the
   right. On a phone there is only ever one of them on screen, and the URL
   (?m=<matchId>) is what decides which.

   Messages arrive through ZC.store.listenMessages — a Firestore snapshot in
   one mode, a storage event plus a poll in the other — and every one of them
   is written into the DOM with textContent. Nothing on this page ever goes
   near innerHTML.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // This file is the matches page's script; elsewhere there is nothing to do.
  const layoutEl = document.getElementById('matches-layout');
  if (!layoutEl) return;
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] matches.js needs js/utils.js to be loaded first.');
    return;
  }
  // Tolerate a duplicated <script> tag.
  if (layoutEl.dataset.zcMatches === '1') return;
  layoutEl.dataset.zcMatches = '1';

  const el = ZC.util.el;
  const $ = ZC.util.$;
  const $$ = ZC.util.$$;

  /* ------------------------------------------------------------------------
     1. Constants
     ------------------------------------------------------------------------ */

  const MESSAGE_MAX = 1000;          // matches the store's cap and the rules
  const COUNTER_FROM = 900;          // show the character counter this late
  const COMPOSER_ROWS = 5;           // the composer grows to five rows, then scrolls
  const NEAR_BOTTOM_PX = 80;         // "already at the bottom" tolerance
  const FIRST_DELIVERY_MS = 12000;   // how long a live list may take before we say so
  const STAMP_TICK_MS = 60000;       // keep relative timestamps honest
  const LOCKED_AVATARS = 5;          // placeholder faces behind the Premium blur
  const NEW_MATCH_NAME_MAX = 14;     // the strip is 76px wide; keep labels short

  /* ------------------------------------------------------------------------
     2. Elements and state
     ------------------------------------------------------------------------ */

  const dom = {
    pageHead: document.querySelector('#main .page-head'),
    listPane: document.getElementById('list-pane'),
    chatPane: document.getElementById('chat-pane'),
    newCard: document.getElementById('new-matches-card'),
    newStrip: document.getElementById('new-matches'),
    newCount: document.getElementById('new-matches-count'),
    unreadBadge: document.getElementById('unread-badge'),
    listLoading: document.getElementById('list-loading'),
    list: document.getElementById('match-list'),
    listEmpty: document.getElementById('list-empty'),
    listError: document.getElementById('list-error'),
    listRetry: document.getElementById('list-retry'),
    likesCard: document.getElementById('likes-card'),
    likesBadge: document.getElementById('likes-badge'),
    likesBody: document.getElementById('likes-body'),
    placeholder: document.getElementById('chat-placeholder'),
    chat: document.getElementById('chat'),
    back: document.getElementById('chat-back'),
    peerPhoto: document.getElementById('chat-peer-photo'),
    peerName: document.getElementById('chat-peer-name'),
    peerMeta: document.getElementById('chat-peer-meta'),
    real: document.getElementById('chat-real'),
    menu: document.getElementById('chat-menu'),
    log: document.getElementById('chat-log'),
    form: document.getElementById('chat-form'),
    input: document.getElementById('chat-input'),
    send: document.getElementById('chat-send'),
    count: document.getElementById('chat-count'),
    status: document.getElementById('chat-status'),
    held: null           // where held reports say they are waiting: made by sayHeld on first use, and kept where the person is by placeHeld
  };

  const state = {
    me: null,            // my UserDoc
    matches: [],         // MatchView[], most recent activity first
    active: null,        // the open MatchView, or null
    rendered: [],        // messages currently in the log, in order
    lastDay: null,       // day key of the last separator drawn
    unsubscribe: null,   // teardown for the open conversation's listener
    corpus: null,        // TF-IDF corpus, built lazily for "view profile"
    draft: null,         // ?draft= text waiting for the composer of the ?m= conversation (see firstViews)
    unsent: Object.create(null), // matchId -> { text, name } of a failed send, kept for that conversation (see giveBack)
    loading: true,
    error: null,
    sending: false,
    asking: 0,           // sends and reports still on their way, each asking before the page is left (see startAsking)
    firstPaint: true,    // suppresses "new message" announcements on open
    gotFirst: false,     // whether the live list has delivered at least once
    listFailed: false,   // whether the page has said its list failed, which "Try again" does not undo (see firstViews)
    putAway: false,      // whether the page was put away before its list's first delivery (see teardown and firstViews)
    ended: false,        // the open conversation was ended by the other side
    readRefused: null,   // matchId whose unread counter the store last refused to clear
    offering: null,      // the last offer to block, settled once it is answered and its block made (see offerBlock)
    mending: false,      // the box is being edited by keepMarksPaired itself, not by the person
    mendFrom: null       // the box's text before a delete only the browser knows the reach of (see keepMarksPaired)
  };

  // Wide enough for both panes at once — the same breakpoint .two-pane uses.
  const wideQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 900px)')
    : null;

  let listStop = null;
  let listDeadline = null;
  let stampTimer = null;

  // Fingerprint of the left pane as it is currently painted. Rebuilding a row
  // the user has already pressed down on cancels their click: mousedown lands
  // on the old node, the rebuild detaches it, and with no common ancestor left
  // for mouseup the browser never fires a click at all. `renderList` runs on
  // every delivery of the live list, and some deliveries change nothing this
  // pane draws: in firebase mode the other person reading what was sent
  // rewrites their own unread counter on the shared match document, and that
  // alone is a delivery; in both modes `markRead`'s own write comes back as one
  // after the row has already been drawn as read. This is what lets those
  // leave the rows alone. Without it, a tap on a conversation silently does
  // nothing whenever one of them lands mid-press. (This comment used to blame
  // a 20-second poll and a refresh on window focus. Both are gone; the reason
  // this exists is not.)
  let listPainted = null;

  /* ------------------------------------------------------------------------
     3. Small helpers
     ------------------------------------------------------------------------ */

  /** Toast that survives ZC.ui being unavailable. */
  function toast(message, kind) {
    if (ZC.ui && typeof ZC.ui.toast === 'function') ZC.ui.toast(message, kind || 'info');
  }

  /**
   * Say something in the page's live region.
   * @param {string} message sentence to announce
   * @returns {void}
   */
  function announce(message) {
    if (dom.status) dom.status.textContent = message || '';
  }

  /** The `profile` sub-document, always an object. */
  function prof(doc) {
    return (doc && doc.profile && typeof doc.profile === 'object') ? doc.profile : {};
  }

  /**
   * Display name, never one that shows nothing. A name of nothing but the
   * marks the store keeps, or of other characters drawn as nothing, is
   * "Someone", as an empty one is (ZC.util.visibleText): written past the
   * store as two U+200F, the conversation's header read ", 33", at 390x844
   * and at 1280x800, and so did two U+200B or two U+3164.
   */
  function nameOf(doc) {
    const name = doc && typeof doc.displayName === 'string' ? doc.displayName.trim() : '';
    return ZC.util.visibleText(name) ? name : 'Someone';
  }

  /**
   * First word of a name, trimmed to fit the new-matches strip: the first
   * that shows something (ZC.util.visibleText). For a name of two U+200F, a
   * space and "Kai", the strip showed the two marks, which draw nothing, at
   * 390x844 and at 1280x800.
   */
  function shortNameOf(doc) {
    const first = nameOf(doc).split(/\s+/).filter(function (word) { return ZC.util.visibleText(word); })[0] || 'Someone';
    return first.length > NEW_MATCH_NAME_MAX ? first.slice(0, NEW_MATCH_NAME_MAX - 1) + '…' : first;
  }

  /** Age to display, or null when there is none or they hid it. */
  function ageOf(doc) {
    const p = prof(doc);
    if (p.showAge === false) return null;
    const age = Number(p.age);
    if (isFinite(age) && age > 0) return Math.round(age);
    const derived = ZC.util.ageFromBirthdate(p.birthdate);
    return derived === null ? null : derived;
  }

  /** Tag metadata for an interest slug, falling back to the raw slug. */
  function tagOf(slug) {
    const table = ZC.INTEREST_BY_SLUG || {};
    const tag = table[slug];
    if (tag) return { label: tag.label || slug, emoji: tag.emoji || '' };
    return { label: String(slug || ''), emoji: '' };
  }

  /**
   * 'Active just now' / 'Active 4h ago' / 'Active on 5 Mar', or '' when we have
   * never seen them. timeAgo() switches to a date past a week, and
   * "Active 5 Mar ago" is not a sentence.
   * @param {Object} doc a UserDoc
   * @returns {string}
   */
  function activeText(doc) {
    const ago = ZC.util.timeAgo(doc && doc.lastActiveAt);
    if (!ago) return '';
    if (ago === 'just now') return 'Active just now';
    return /^\d+[mhd]$/.test(ago) ? 'Active ' + ago + ' ago' : 'Active on ' + ago;
  }

  /** Sort key for a conversation: its last message, else the match itself. */
  function activityAt(match) {
    return Date.parse((match && (match.lastMessageAt || match.createdAt)) || 0) || 0;
  }

  /** Most recent conversation first, ties broken by id so it never jitters. */
  function byActivity(a, b) {
    const delta = activityAt(b) - activityAt(a);
    if (delta !== 0) return delta;
    return String(a.matchId).localeCompare(String(b.matchId));
  }

  /** Total unread messages across every conversation. */
  function totalUnread() {
    return state.matches.reduce(function (sum, match) {
      return sum + Math.max(0, Number(match.unread) || 0);
    }, 0);
  }

  /** Replace every child of a node. */
  function fill(node, children) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
    ZC.util.append(node, children);
  }

  /** Show or hide a node with the shared .hidden class. */
  function show(node, visible) {
    if (node) node.classList.toggle('hidden', !visible);
  }

  /* ------------------------------------------------------------------------
     4. URL and pane visibility
     ------------------------------------------------------------------------ */

  /**
   * Point the address bar at the open conversation without adding a history
   * entry, and drop any `draft` that has already been consumed.
   * @param {string|null} matchId the open match, or null for the list
   * @returns {void}
   */
  function syncUrl(matchId) {
    if (!window.history || typeof window.history.replaceState !== 'function') return;
    try {
      const url = new URL(window.location.href);
      if (matchId) url.searchParams.set('m', matchId);
      else url.searchParams.delete('m');
      url.searchParams.delete('draft');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (err) {
      // A URL we cannot rewrite (file:// in some browsers) is not a failure —
      // the page works, it just will not be linkable.
    }
  }

  /** True when both panes fit side by side. */
  function isWide() {
    return !!(wideQuery && wideQuery.matches);
  }

  /**
   * Show the panes that belong on this screen: both on desktop, and exactly
   * one — list or chat — on a phone.
   * @returns {void}
   */
  function applyPanes() {
    const wide = isWide();
    const open = !!state.active;
    show(dom.listPane, wide || !open);
    show(dom.chatPane, wide || open);
    show(dom.chat, open);
    show(dom.placeholder, wide && !open);
    // The back button only means something where the list is off screen.
    show(dom.back, !wide);
    // On a phone an open conversation is sized to the screen between the
    // header and the tab bar (components.css, .chat), and the page heading
    // above it pushed it down by its own height: the composer sat below the
    // screen and the newest message under the tab bar. The heading is only
    // hidden from sight — the page keeps its h1 for a screen reader.
    if (dom.pageHead) dom.pageHead.classList.toggle('sr-only', !wide && open);
    placeHeld();
  }

  /**
   * Put the box a held report says it is waiting in (see sayHeld) where the
   * person is: in the open conversation, between its messages and its
   * composer, and at the top of the list while no conversation is open. In
   * the conversation it takes its height from the messages, which scroll
   * above it, and components.css holds it to a quarter of the conversation,
   * where it scrolls itself, so the header and the composer stay where they
   * were for as long as the messages have room to give: in a conversation
   * 320px tall, a draft of up to four lines. Past that the foot of the
   * composer goes 7 to 9px past the conversation's, where .chat clips it,
   * and the text box and Send stay whole and take a press. Left in the
   * conversation, it would go out of sight with it on a phone, where Back
   * hides the conversation, while the report still waits. Called by
   * applyPanes, so it follows the panes.
   * @returns {void}
   */
  function placeHeld() {
    const box = dom.held;
    if (!box) return;
    if (state.active && dom.chat && dom.form && dom.form.parentNode === dom.chat) {
      if (box.parentNode !== dom.chat || box.nextSibling !== dom.form) dom.chat.insertBefore(box, dom.form);
      return;
    }
    if (!dom.listPane) return;
    // After the pane's own heading, which is only there for a screen reader.
    const heading = document.getElementById('list-heading');
    const after = heading && heading.parentNode === dom.listPane ? heading : null;
    if (box.parentNode === dom.listPane && box.previousSibling === after) return;
    dom.listPane.insertBefore(box, after ? after.nextSibling : dom.listPane.firstChild);
  }

  /* ------------------------------------------------------------------------
     5. The conversation list
     ------------------------------------------------------------------------ */

  /**
   * Make a link to a conversation swap the panes instead of reloading, but
   * leave its href intact for middle-click, bookmarks and no-JS crawlers.
   * Shared by the rows and the new-matches strip: the strip was a bare link,
   * so a tap on it loaded the whole page again — the boot, the list
   * subscription and the likes panel all over — and the page it loaded took
   * the `?m=` it arrived with for a link somebody followed, so focus was left
   * on <body> instead of being handed to the conversation.
   * @param {HTMLElement} link the <a> to wire
   * @param {string} matchId the match it opens
   * @returns {HTMLElement} the same link
   */
  function opensInPlace(link, matchId) {
    link.addEventListener('click', function (event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      openMatch(matchId, true);
    });
    return link;
  }

  /**
   * One entry in the horizontally scrolling "new matches" strip.
   *
   * The first word under the face is drawn in its own direction, as the
   * list's name is (see buildRow). With the page's left-to-right, the first
   * word of "נ. כהן", an initial and a surname, had its period drawn first,
   * at its right, where its reader starts. "Who liked you" draws the same
   * word the same way (see likerStrip).
   * @param {Object} match a MatchView with no messages yet
   * @returns {HTMLElement}
   */
  function buildNewMatch(match) {
    const name = nameOf(match.other);
    return opensInPlace(el('a', {
      class: 'new-match',
      dataset: { matchId: match.matchId },
      attrs: {
        href: 'matches.html?m=' + encodeURIComponent(match.matchId),
        'aria-label': 'Open your new match with ' + name
      }
    }, [
      el('img', {
        class: 'new-match-avatar',
        attrs: { src: ZC.util.photoOf(match.other), alt: '', width: '64', height: '64', decoding: 'async' },
        on: { error: ZC.util.photoFallback(match.other) }
      }),
      el('span', { text: shortNameOf(match.other), attrs: { dir: 'auto' } })
    ]), match.matchId);
  }

  /**
   * One conversation row: avatar, name, preview, relative time and — when
   * there is something waiting — a bolder row and an unread dot.
   * @param {Object} match a MatchView
   * @returns {HTMLElement} the <li>
   */
  function buildRow(match) {
    const name = nameOf(match.other);
    const unread = Math.max(0, Number(match.unread) || 0);
    const preview = typeof match.lastMessage === 'string' && match.lastMessage.trim()
      ? ZC.util.withIsolatesClosed(match.lastMessage.trim(), { lineBreaksAsSpaces: true })
      : 'You matched — say something first.';
    const stamp = ZC.util.timeAgo(match.lastMessageAt || match.createdAt);

    // The row is named by its own text, not by an aria-label. A label replaced
    // everything visible, so a screen reader heard "Devin A., 1 unread message,
    // last activity 1d" and never the message the row shows. The hidden spans
    // add only what the eye gets from styling — the unread state is a bold row
    // and a dot, the stamp is just "1d" — and the punctuation that keeps the
    // parts apart when they are read as one name. Placement is load-bearing:
    // a browser puts a space at every block boundary, so punctuation leads
    // nothing ("Sam W. : …" when it did); .match-row-name is read back as the
    // person's name and .match-row-time is rewritten by refreshStamps(), so
    // neither holds hidden text; and nothing hidden follows the preview, whose
    // unwrapped text an out-of-flow span at its end would carry past the
    // right edge (measured: the page grew to 688px wide on a 390px phone).
    // Reading the stamp from the DOM also ends a staleness: the label was
    // never refreshed, so its "last activity" outlived the stamp beside it.
    //
    // The name and the preview are drawn in their own direction, as the
    // bubbles are (see buildMessage). With the page's left-to-right, "נועה ל."
    // had its period drawn first, and "אני אוהבת jazz וגם קפה!" read from its
    // "!" and its last clause, the message's or the other person's. dir="auto"
    // takes the direction of the first letter that has one and passes over
    // anything with a dir of its own, so the hidden English in front of an
    // unread message carries dir="ltr", and the message decides. An isolate
    // the message leaves open is closed here as in its bubble, on the preview
    // as the row lays it out, a line feed drawn as a space: the preview of an
    // opener whose closing mark a Backspace removed read "What’s the best
    // thing about ! Israel , אביב תל" at 390x844 and at 1280x800. Closed at
    // each line feed, as the bubble's lines are, an isolate opened on one
    // line and closed on the next was closed early, and the place it held
    // read "אביב תל , Israel" from the left at both sizes.
    const unreadText = unread ? unread + ' unread ' + (unread === 1 ? 'message' : 'messages') + ': ' : '';

    const row = el('a', {
      class: 'match-row' +
        (unread ? ' is-unread' : '') +
        (state.active && state.active.matchId === match.matchId ? ' is-active' : ''),
      dataset: { matchId: match.matchId },
      attrs: { href: 'matches.html?m=' + encodeURIComponent(match.matchId) }
    }, [
      el('img', {
        class: 'match-row-avatar',
        attrs: { src: ZC.util.photoOf(match.other), alt: '', width: '52', height: '52', decoding: 'async' },
        on: { error: ZC.util.photoFallback(match.other) }
      }),
      el('span', { class: 'match-row-body' }, [
        el('span', { class: 'match-row-name', text: name, attrs: { dir: 'auto' } }),
        el('span', { class: 'match-row-preview', attrs: { dir: 'auto' } }, [
          unreadText ? el('span', { class: 'sr-only', text: unreadText, attrs: { dir: 'ltr' } }) : null,
          preview
        ])
      ]),
      stamp ? el('span', { class: 'sr-only', text: 'last activity' }) : null,
      el('span', { class: 'match-row-time', text: stamp }),
      el('span', { class: 'match-row-dot', attrs: { 'aria-hidden': 'true' } })
    ]);
    if (state.active && state.active.matchId === match.matchId) row.setAttribute('aria-current', 'true');

    return el('li', {}, [opensInPlace(row, match.matchId)]);
  }

  /**
   * Everything the strip and the rows draw, in one comparable string, so a
   * delivery that brings nothing new can leave their nodes alone.
   *
   * Deliberately built from raw timestamps rather than their timeAgo text: a
   * relative stamp changes as the clock advances even when nothing about the
   * conversation has, and a fingerprint that drifted on its own would turn
   * deliveries that change nothing into repaints — exactly what it exists to
   * prevent. The displayed stamps are kept honest separately, in
   * refreshStamps(), by a ticker that runs for as long as the page does.
   * @param {Object[]} fresh matches nobody has written to yet
   * @param {Object[]} rows every match, in the order they are listed
   * @returns {string}
   */
  function listFingerprint(fresh, rows) {
    return JSON.stringify([
      state.active ? state.active.matchId : '',
      fresh.map(function (match) {
        return [match.matchId, shortNameOf(match.other), ZC.util.photoOf(match.other)];
      }),
      rows.map(function (match) {
        return [
          match.matchId,
          nameOf(match.other),
          ZC.util.photoOf(match.other),
          Math.max(0, Number(match.unread) || 0),
          typeof match.lastMessage === 'string' ? match.lastMessage : '',
          match.lastMessageAt || match.createdAt || ''
        ];
      })
    ]);
  }

  /**
   * Repaint the whole left pane from state: the new-matches strip, the
   * conversation rows, the unread badge and whichever empty state applies.
   * @returns {void}
   */
  function renderList() {
    show(dom.listLoading, state.loading);
    show(dom.listError, !state.loading && !!state.error);
    show(dom.list, !state.loading && !state.error && state.matches.length > 0);
    show(dom.listEmpty, !state.loading && !state.error && state.matches.length === 0);

    if (state.loading || state.error) {
      show(dom.newCard, false);
      show(dom.unreadBadge, false);
      listPainted = null;
      return;
    }

    // Matches nobody has written to yet get the strip at the top.
    const fresh = state.matches
      .filter(function (match) { return !match.lastMessageAt; })
      .sort(function (a, b) {
        return (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0);
      });
    show(dom.newCard, fresh.length > 0);
    if (dom.newCount) dom.newCount.textContent = String(fresh.length);

    // Every match appears in the list, newest activity first. Both node sets
    // are replaced together, and only when something they show has changed.
    const rows = state.matches.slice().sort(byActivity);
    const fingerprint = listFingerprint(fresh, rows);
    if (fingerprint !== listPainted) {
      listPainted = fingerprint;
      fill(dom.newStrip, fresh.map(buildNewMatch));
      fill(dom.list, rows.map(buildRow));
    }

    const unread = totalUnread();
    show(dom.unreadBadge, unread > 0);
    if (dom.unreadBadge) {
      dom.unreadBadge.textContent = unread + ' unread';
    }
  }

  /* ------------------------------------------------------------------------
     6. Who liked you
     ------------------------------------------------------------------------ */

  /** True when this plan is allowed to see who liked them. */
  function canSeeLikes() {
    return !!(ZC.config && ZC.config.planAllows(state.me, 'seeLikedYou'));
  }

  /**
   * Whether this account's plan ranks with the adaptive term, asked of the
   * limits table through ZC.config.planAllows, as the deck asks it. The
   * profile card here asked the plan's name instead, so with the table saying
   * otherwise it scored a match with a term the deck that found them did not
   * use.
   * @returns {boolean}
   */
  function adaptiveRanking() {
    return !!(ZC.config && ZC.config.planAllows(state.me, 'adaptiveWeights'));
  }

  /**
   * A copy of a UserDoc with the Discover filters it sets opened up: shown in
   * Discover, open to every gender and every age, and — unless `keepDistance`
   * — with no distance limit. The engine names only the first hard filter that
   * fails, never whose setting it was, so this is how a caller asks: score
   * again with one side's filters opened, and see whether it still fails.
   * @param {Object} doc a UserDoc
   * @param {boolean} [keepDistance] leave the distance limit as it is
   * @returns {Object} a shallow copy with its own `preferences`
   */
  function withoutFilters(doc, keepDistance) {
    const opened = { discoverable: true, interestedIn: [], ageMin: null, ageMax: null };
    if (!keepDistance) opened.maxDistanceKm = null;
    const copy = Object.assign({}, doc);
    copy.preferences = Object.assign({}, doc && doc.preferences, opened);
    return copy;
  }

  /**
   * Where a waiting liker stands with this account's deck: 'deck' when the
   * deck will show them, 'yours' when this account's own filters are all that
   * keep them out, and 'theirs' when they would stay out whatever those
   * filters said — their own filters, a paused Discover, an unfinished profile.
   *
   * The store lists everyone waiting on an answer and applies only block
   * lists; the deck also drops whoever fails one of the engine's hard filters.
   * So this asks the engine the deck ranks with, of the documents the panel
   * already holds: no read is spent finding out.
   * @param {Object} doc a liker's UserDoc
   * @returns {string} 'deck', 'yours' or 'theirs'
   */
  function deckStanding(doc) {
    if (!ZC.matching || typeof ZC.matching.scoreCandidate !== 'function') return 'deck';
    if (!ZC.matching.scoreCandidate(state.me, doc).hardFail) return 'deck';
    return ZC.matching.scoreCandidate(withoutFilters(state.me), doc).hardFail ? 'theirs' : 'yours';
  }

  /**
   * One strip of likers' faces. Each is a link to where answering them
   * happens, or not a link at all when nothing this account can do would.
   * The first word under each face is drawn in its own direction, as the
   * new-matches strip's is (see buildNewMatch): "נ." had its period drawn
   * first here too.
   * @param {Object[]} likes UserDocs
   * @param {string|null} href where a tap goes, or null for no link
   * @param {string} says what follows the name in each link's accessible name
   * @returns {HTMLElement}
   */
  function likerStrip(likes, href, says) {
    return el('div', { class: 'new-matches' }, likes.map(function (doc) {
      const face = [
        el('img', {
          class: 'new-match-avatar',
          attrs: { src: ZC.util.photoOf(doc), alt: '', width: '64', height: '64', decoding: 'async' },
          on: { error: ZC.util.photoFallback(doc) }
        }),
        el('span', { text: shortNameOf(doc), attrs: { dir: 'auto' } })
      ];
      return href
        ? el('a', { class: 'new-match', attrs: { href: href, 'aria-label': nameOf(doc) + says } }, face)
        : el('span', { class: 'new-match' }, face);
    }));
  }

  /**
   * The Premium view: real faces and real names, sorted by what will answer
   * them. The ones the deck will show go to Discover. This used to send every
   * one of them there, beside "liked you and are still in your deck", when the
   * deck had already dropped whoever its filters failed: at a 50 km limit, five
   * of the nine seeded likers, who then sat in this panel and the nav badge
   * with a link to a deck that was never going to show them. The rest are
   * listed apart, with what would bring them back when there is anything, so
   * the panel still counts everyone the badge does.
   * @param {Object[]} likes UserDocs who liked me
   * @returns {Node[]}
   */
  function likesUnlocked(likes) {
    if (!likes.length) {
      return [el('p', { class: 'text-muted', text: 'Nobody is waiting on an answer right now. New likes will show up here.' })];
    }
    const by = { deck: [], yours: [], theirs: [] };
    likes.forEach(function (doc) { by[deckStanding(doc)].push(doc); });
    const out = [];
    if (by.deck.length) {
      out.push(likerStrip(by.deck, 'dashboard.html', ' liked you. Open Discover to answer.'));
      out.push(el('p', { class: 'field-hint', text: by.deck.length === 1
        ? 'One person liked you and is still in your deck. Like them back and the conversation opens straight away.'
        : by.deck.length + ' people liked you and are still in your deck. Like them back and the conversation opens straight away.' }));
    }
    if (by.yours.length) {
      out.push(likerStrip(by.yours, 'settings.html', ' liked you but is outside your current filters. Open Settings to widen them.'));
      out.push(el('p', { class: 'field-hint', text: (by.yours.length === 1
        ? 'One person liked you but is'
        : by.yours.length + ' people liked you but are') +
        ' outside your current filters, so your deck will not show them. Widen your filters in Settings to answer.' }));
    }
    if (by.theirs.length) {
      out.push(likerStrip(by.theirs, null, ''));
      out.push(el('p', { class: 'field-hint', text: (by.theirs.length === 1
        ? 'One person liked you but is'
        : by.theirs.length + ' people liked you but are') +
        ' not in your deck right now, and widening your filters alone would not bring them back.' }));
    }
    return out;
  }

  /**
   * The free view: an honest count, placeholder faces behind a blur, and a
   * link to the plan page. The blurred avatars are generated from a constant
   * seed on purpose — nothing about the real people is sent to the DOM.
   * @param {number} count how many people are waiting
   * @returns {Node[]}
   */
  function likesLocked(count) {
    if (!count) {
      return [
        el('p', { class: 'text-muted', text: 'Nobody is waiting on an answer right now.' }),
        el('p', { class: 'field-hint', text: 'Premium names the people who liked you, including any your deck cannot show. The count above is accurate either way.' })
      ];
    }
    const faces = [];
    for (let i = 0; i < Math.min(count, LOCKED_AVATARS); i += 1) {
      faces.push(el('span', { class: 'new-match' }, [
        el('img', {
          class: 'new-match-avatar',
          attrs: { src: ZC.util.avatarDataUri('zc-locked-' + i, '?'), alt: '', width: '64', height: '64' }
        }),
        el('span', { text: 'Hidden' })
      ]));
    }
    return [
      // The strip scrolls sideways, and a scrollable box with no focusable
      // children becomes a Tab stop in Chrome. This one is decoration hidden
      // from the accessibility tree, so tabindex takes that focusability back.
      el('div', { class: 'new-matches blurred', attrs: { 'aria-hidden': 'true', tabindex: '-1' } }, faces),
      el('div', { class: 'upsell' }, [
        el('p', {
          text: count === 1
            ? 'One person has already liked you.'
            : count + ' people have already liked you.'
        }),
        el('p', {
          class: 'field-hint',
          text: 'Those faces are placeholders, not blurred photos — free accounts never receive the real ones. Premium reveals who they are. Keep swiping and you may meet some of them in the deck, but only the ones your filters, and theirs, still allow.'
        }),
        el('a', { class: 'btn btn-primary', attrs: { href: 'subscription.html' }, text: 'See what Premium changes' })
      ])
    ];
  }

  // Bumped by every render of the panel, so a slower read for the plan the
  // page was on cannot land on top of one for the plan it is on now. Zero
  // until the page first asks for the panel.
  let likesAsked = 0;

  /**
   * Load and render the "who liked you" panel for the current plan.
   * @param {boolean} [reread] on a plan that sees who liked you, read the
   *   account again before sorting them: the draws after an unmatch or a
   *   block here, and for a list whose first delivery came after the page
   *   said it failed or after the page was put away (see firstViews), ask
   *   for this
   * @returns {Promise<void>}
   */
  async function renderLikes(reread) {
    if (!dom.likesCard || !dom.likesBody || !state.me) return;
    likesAsked += 1;
    const asked = likesAsked;
    try {
      // The plan is decided BEFORE anything is read. This used to fetch every
      // waiting liker's profile on every plan and then, on free, draw only
      // `likes.length` as placeholders — beside the sentence "free accounts
      // never receive the real ones". They were received: read, billed, and
      // written into the face cache for five minutes. A free account asks for
      // a number now, and gets one.
      const unlocked = canSeeLikes();
      let body;
      if (unlocked) {
        // Premium sorts the people with this page's copy of the account (see
        // deckStanding and onAccountDoc), so a draw the page makes by itself,
        // after an unmatch or a block here or for a list that came after a
        // failure or after the page was put away, reads the account again
        // first: one more read of users/{uid} each, on Premium alone.
        // Counted against the emulators (10-firebase), the draw after "Try
        // again" read users/{uid} twice on Premium, this re-read and then
        // getLikesReceived's own read for its block list (data-store.js
        // pendingOf), each answered by the server, and once on Free. A
        // discovery or profile save tells no other tab, and another device
        // can tell no tab at all. In demo mode, with the age range narrowed
        // to 18 in Settings in another tab and Sam then unmatched here, the
        // panel drawn again said all nine likers were "still in your deck",
        // where a reload put all nine outside the filters. The first draw of
        // a list that came with no failure, on a page that was not put away
        // before it, sorts with the copy the page's guard read just before
        // it (see firstViews), and a plan switch's with the copy that brought
        // it. A copy with another plan has the panel drawn again for that plan
        // (onAccountDoc), and this draw goes no further.
        //
        // A re-read that fails tells the person nothing. refresh() keeps the
        // copy the page had and warns in the console, and the panel is drawn
        // with that copy, as every draw was before the page read again.
        // Against the emulators, with the SDK's network off for "Try again",
        // getLikesReceived's own read of users/{uid}, which comes straight
        // after this one (for its block list, data-store.js pendingOf),
        // failed as the re-read did, and the panel was left out, as any panel
        // that cannot load is (below). Only a re-read refused on its own
        // draws with the page's copy: with ZC.store.getUser refusing it once
        // and the range narrowed to 18 on another device, the panel sent all
        // three likers to Discover where a reload sent them to Settings, with
        // that warning and nothing else. A notice would be the page's only
        // one for a read that fails behind it: the panel's own reads leave it
        // out with a warning, and the nav's counts warn once (app.js
        // warnOnce). Nor is the panel left out for it, as the rule for a read
        // the panel cannot make would have it: refresh() answers a failure
        // with the copy it kept, as it answers every caller, and the deck's
        // "Check again" ranks with that copy the same way (dashboard.js
        // load). A liker sent to Discover whom the deck will not show is what
        // every draw risked before the page read again, and the next draw the
        // page makes by itself reads again.
        //
        // Nor is a change saved elsewhere after the re-read has answered, and
        // before getLikesReceived's own reads have, taken up by this draw:
        // that read of users/{uid} is used for its block list alone. Round
        // 30's review saved the range on the other device inside that window,
        // with getLikesReceived held 3 s, and the panel was drawn with the
        // re-read's copy, Discover 3 where a reload showed Settings 3. It is
        // the window any read has, and the next draw the page makes by itself
        // reads again; sorting with that second read would take
        // getLikesReceived handing back the account it read, to close the gap
        // between the two reads: two round trips, its query of the likers
        // (data-store.js likeSenders) and then that read.
        if (reread && typeof ZC.auth.refresh === 'function') {
          await ZC.auth.refresh();
          if (asked !== likesAsked) return;
        }
        const received = await ZC.store.getLikesReceived(state.me.uid);
        body = likesUnlocked(Array.isArray(received) ? received : []);
      } else {
        body = likesLocked(Math.max(0, Number(await ZC.store.countLikesReceived(state.me.uid)) || 0));
      }
      if (asked !== likesAsked) return;
      show(dom.likesCard, true);
      show(dom.likesBadge, !unlocked);
      fill(dom.likesBody, body);
    } catch (err) {
      if (asked !== likesAsked) return;
      // A panel that cannot load simply does not appear; it is never the point
      // of the page. Nor does it come back by itself once its reads would go
      // through again: round 30's review left one out with the SDK offline,
      // and it was still out 4 s after the network came back, and after the
      // rules were put back following a refusal. The next draw the page makes
      // (an unmatch or a block here, "Try again", a plan switch) or a reload
      // brings it back. Nothing tells the page that a read would go through
      // now, and the panel is not worth a retry of its own.
      console.warn('[zc] Who-liked-you could not load:', err);
      show(dom.likesCard, false);
    }
  }

  /**
   * Take up each newer copy of the account handed to this page, such as the
   * re-read another tab's plan switch has it make (app.js `accountChanged`)
   * or the one `renderLikes` makes, and draw the who-liked-you panel again
   * when its plan changes what the panel may show. The page kept the plan it
   * loaded with, so after a switch to Premium elsewhere it went on blurring
   * who liked you beside a nav counting them. It kept the rest of the copy it
   * loaded with as well, and Premium's panel sorts who liked you with that
   * copy (see deckStanding): the preferences, the profile, whose age, gender
   * and place the engine's filters read because they are mutual, and the
   * block list. In demo mode, with the age range narrowed to 18 in Settings
   * in another tab and Premium then switched on in a third, the panel drawn
   * for the switch said all nine likers were "still in your deck", where a
   * reload put all nine outside the filters; so it did with "Show me" cut to
   * men there, where a reload kept one of the nine in the deck, and with a
   * birthdate saved 99 years back in a profile tab, where a reload said
   * widening the filters would not bring them back. Those three are taken
   * whole, as the deck takes them (dashboard.js `onAccountDoc`), and the
   * scoring corpus, which holds this account's bio, is built again when next
   * asked for. The page writes only the block list, each block from a fresh
   * read of the account (see endMatch), so a copy read before a block made
   * here can land after it and leave that block out. Nothing on screen
   * changes: the unmatch that goes before a block ends the conversation and
   * leaves this account's pass on record, so the person blocked is neither a
   * match here nor waiting on an answer. Drawing the panel again reads what
   * it reads on a page load, for the plan it is on now; before the page has
   * asked for the panel at all, its first draw does that.
   * @param {Object|null} doc UserDoc, or null once signed out
   * @returns {void}
   */
  function onAccountDoc(doc) {
    if (!doc || !state.me || doc.uid !== state.me.uid) return;
    if (doc.preferences) state.me.preferences = doc.preferences;
    if (doc.profile) {
      state.me.profile = doc.profile;
      state.corpus = null;
    }
    if (Array.isArray(doc.blocked)) state.me.blocked = doc.blocked;
    if (doc.plan === state.me.plan) return;
    const could = canSeeLikes();
    state.me.plan = doc.plan;
    if (likesAsked > 0 && canSeeLikes() !== could) renderLikes();
  }

  /* ------------------------------------------------------------------------
     7. Messages
     ------------------------------------------------------------------------ */

  /** Local calendar day of a timestamp, used to place separators. */
  function dayKey(dateLike) {
    return ZC.util.todayKey(dateLike);
  }

  /**
   * 'Today', 'Yesterday' or a plain date, for the separator between days.
   * @param {*} dateLike message timestamp
   * @returns {string}
   */
  function dayLabel(dateLike) {
    const key = dayKey(dateLike);
    if (key === ZC.util.todayKey()) return 'Today';
    // The calendar's yesterday: not the day it was 24 hours ago, and not this
    // time of day one date back. The day clocks go forward is short, so just
    // after it, 24 hours back is two days back. The day they go back is long,
    // so late in it, 24 hours back is still today. Where the hour skipped is
    // the last of its day, as in Nuuk, one date back from 23:30 the next
    // evening is a time that never existed, and it resolves to today. Noon
    // keeps its date through clock changes (only a day skipped whole, as a
    // zone crossed the date line, has no noon), so noon one date back is
    // yesterday.
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    if (key === ZC.util.todayKey(yesterday)) return 'Yesterday';
    return ZC.util.fmtDate(dateLike) || key;
  }

  /**
   * The relative stamp under a bubble, with the exact time as its title — or
   * 'Sending…' for a message the server does not have yet. Only the Firestore
   * adapter delivers those (see `listenMessages` in data-store.js): with no
   * connection the SDK shows its own write at once and holds it in memory, so
   * a time here would say "sent" about a message leaving the page would lose.
   * @param {Object} message a MessageDoc
   * @returns {string}
   */
  function stampText(message) {
    if (message.pending) return 'Sending…';
    return ZC.util.timeAgo(message.createdAt) || '';
  }

  /**
   * One message bubble. `text` is the only user-authored string on this page
   * that a reader ever sees at full length, and it goes in as text content.
   *
   * It is drawn in its own direction, a line at a time, as the box it was
   * typed in draws it. The browser's stylesheet gives the composer, a
   * textarea with dir="auto", `unicode-bidi: plaintext`, and the bubble gets
   * the same two: dir="auto" here, and the plaintext on .msg-text
   * (css/components.css). Plaintext lays each line out in the direction of
   * its own first letter that has one, so Hebrew or Arabic runs right to left
   * and English as before; dir="auto" gives the bubble as a whole the
   * direction of the message's first such letter. In Chromium the lines are
   * drawn the same without the attribute, measured, a line with no such
   * letter, "12:30?", included: plaintext lays that out left to right either
   * way, as it does in the box.
   *
   * Every bubble used to take the page's left-to-right, and a right-to-left
   * sentence was laid out in that order. Measured word by word with a DOM
   * Range, "אני אוהבת jazz וגם קפה!" ("I love jazz and coffee!") had its "!"
   * at the bubble's right edge, where a right-to-left reader starts, and
   * "וגם קפה" to the right of "jazz", so it read from its last clause to its
   * first; "מה שלומך?" put its question mark first. With dir="auto" alone, a
   * message's first line chose for all of its lines: under "שלום!", "See you
   * at the cafe, ok?" had its "?" first, at its left edge, and under "Hi
   * Devin!" the Hebrew sentence read from its last clause, while the box had
   * laid out each line in its own direction. The bubble's side and its corner
   * come from .msg-me and .msg-them, not from the direction, so a
   * right-to-left message of mine stays on the right. The composer, and the
   * names and the bios on the cards (here, in dashboard.js and in the profile
   * preview) and in the deck's "Why this card, in full" (dashboard.js), are
   * given their own direction with dir="auto" as well, and so are a list
   * row's name and preview (buildRow) and the first word under a face in
   * the new-matches strip and in "Who liked you" (buildNewMatch,
   * likerStrip). A bio keeps its line breaks and each
   * of its lines takes its own direction, as a bubble's do (.swipe-bio and
   * .details-bio in css/components.css); a name has no line breaks, so one
   * direction serves the whole of it. A line of ours that quotes a name, in
   * the header, a dialog, a toast or a notice, or the heading of a
   * conversation with nothing in it (buildNoMessages), sets the name apart
   * with ZC.util.isolate, so the line keeps the page's direction around it.
   *
   * An isolate the message leaves open is the exception: the bubble closes
   * it after the last letter of its line, or takes it out
   * (ZC.util.withIsolatesClosed). An opener's marks are text in the box, and
   * a Backspace past its "?" removed the one that closes the place it
   * quotes: a "!" typed then was drawn in front of the place, at its left,
   * in the box and in the bubble, "What’s the best thing about ! Israel ,
   * אביב תל" at 1280x800. The box now keeps the pair as it is edited
   * (keepMarksPaired), and the bubble closes what a message still leaves
   * open, one another client wrote among them, and draws the "!" after the
   * place.
   * @param {Object} message a MessageDoc
   * @returns {HTMLElement}
   */
  function buildMessage(message) {
    const mine = message.from === state.me.uid;
    const exact = ZC.util.fmtDate(message.createdAt);
    const clock = ZC.util.fmtTime(message.createdAt);
    return el('div', {
      class: 'msg ' + (mine ? 'msg-me' : 'msg-them'),
      dataset: { id: String(message.id || ''), at: String(message.createdAt || '') }
    }, [
      el('p', { class: 'msg-text', text: ZC.util.withIsolatesClosed(message.text || ''), attrs: { dir: 'auto' } }),
      el('span', {
        class: 'msg-time',
        text: (mine ? 'You · ' : '') + stampText(message),
        attrs: { title: exact && clock ? exact + ' at ' + clock : '' }
      })
    ]);
  }

  /**
   * A day separator chip. It keeps the timestamp it was drawn for, because
   * its label does not keep: 'Today' becomes 'Yesterday' at midnight, and
   * `refreshStamps` relabels it from this.
   * @param {*} dateLike timestamp of the first message under it
   * @returns {HTMLElement}
   */
  function buildDay(dateLike) {
    return el('p', {
      class: 'chat-day',
      dataset: { at: String(dateLike || '') },
      text: dayLabel(dateLike)
    });
  }

  /**
   * The "no messages yet" state, with three openers drawn from what the two of
   * you share. Clicking one loads it into the composer rather than sending it —
   * the first thing you say should still be yours to edit.
   * @param {Object} match the open MatchView
   * @returns {HTMLElement}
   */
  function buildNoMessages(match) {
    const name = nameOf(match.other);
    // An opener quoting the place they wrote sets it apart, as the match
    // burst's do (see showMatchBurst in dashboard.js): with nothing around
    // it, "תל אביב, Israel" read "Israel , תל אביב" from the right here too
    // at 1280x800, and "תל Israel , אביב" at 390x844, where the line broke
    // inside it.
    let lines = [];
    try {
      lines = ZC.matching && typeof ZC.matching.icebreakers === 'function'
        ? (ZC.matching.icebreakers(state.me, match.other, { count: 3, quote: ZC.util.isolate }) || [])
        : [];
    } catch (err) {
      console.warn('[zc] Icebreakers unavailable:', err);
    }

    return el('div', { class: 'empty' }, [
      el('span', { class: 'empty-icon', text: '✨', attrs: { 'aria-hidden': 'true' } }),
      // The name is set apart, as the header's is (see buildMessage). With
      // nothing around it, "Say hello to נועה ל." drew the name's period
      // first, at its right, where its reader starts.
      el('h3', { text: 'Say hello to ' + ZC.util.isolate(name) }),
      el('p', {
        text: lines.length
          ? 'Nobody has written anything yet. These openers were built from what the two of you actually have in common — tap one to drop it in the box, then make it yours.'
          : 'Nobody has written anything yet. A specific first line about something on their profile beats “hey” every time.'
      }),
      lines.length ? el('ul', { class: 'icebreakers' }, lines.map(function (line) {
        return el('li', {}, [
          el('button', {
            class: 'icebreaker',
            attrs: { type: 'button' },
            text: line,
            on: {
              click: function () {
                setComposer(line);
                if (dom.input) dom.input.focus();
                announce('Opener loaded into the message box. Edit it, then press Enter to send.');
              },
              // A press puts the opener in the box over whatever is there, so
              // a repeat must not be one (see onePress).
              keydown: onePress
            }
          })
        ]);
      })) : null
    ]);
  }

  /** True when the log is scrolled to (or very near) the newest message. */
  function isNearBottom() {
    if (!dom.log) return true;
    return dom.log.scrollHeight - dom.log.scrollTop - dom.log.clientHeight < NEAR_BOTTOM_PX;
  }

  /** Jump the log to the newest message. */
  function scrollToBottom() {
    if (dom.log) dom.log.scrollTop = dom.log.scrollHeight;
  }

  /**
   * Append one message to the log, drawing a day separator first when the
   * calendar day has changed.
   * @param {Object} message a MessageDoc
   * @returns {void}
   */
  function appendMessage(message) {
    const key = dayKey(message.createdAt);
    if (key !== state.lastDay) {
      dom.log.appendChild(buildDay(message.createdAt));
      state.lastDay = key;
    }
    dom.log.appendChild(buildMessage(message));
    state.rendered.push(message);
  }

  /** Paint the "nobody has written yet" state over an empty log. */
  function showNoMessages(match) {
    if (!dom.log) return;
    fill(dom.log, null);
    state.rendered = [];
    state.lastDay = null;
    dom.log.appendChild(buildNoMessages(match));
    scrollToBottom();
  }

  /**
   * A conversation with nothing in it and a conversation that no longer exists
   * both arrive from listenMessages as an empty list, so an empty delivery is
   * checked against a fresh match list before anything is painted. Getting this
   * wrong wipes a visible history and replaces it with an invitation to write
   * into a match the other person has already ended.
   * @param {Object} match the MatchView the empty delivery belongs to
   * @returns {void}
   */
  function confirmEmptyThread(match) {
    if (!match || !state.me) return;
    if (!state.active || state.active.matchId !== match.matchId) return;

    // Messages the store has delivered as stored are on screen. That is
    // stronger evidence than the empty delivery which started the check: leave
    // the painted conversation alone, or the openers would wipe messages the
    // listener may never send again. If the match has gone, the list's
    // delivery is what closes it (see onViews).
    //
    // Messages still marked pending are no such evidence. In firebase mode a
    // write the server refuses is taken back, and when it was the
    // conversation's only message the taking back is this empty delivery:
    // counted as evidence, the refused message stayed on screen saying
    // 'Sending…' for good, in a conversation that was still there. The demo
    // adapter never marks a message pending, so there this is unchanged.
    if (state.rendered.some(function (message) { return !message.pending; })) return;
    if (state.ended) return;

    // No read. This used to call `getMatches` — one match document and a profile
    // for each of them — every time an empty conversation was opened, to answer
    // a question the live list already knows the answer to. A conversation that
    // has ended leaves the list, and `onViews` is what notices; here, the row
    // still being there means it is simply new.
    const gone = state.gotFirst && !state.matches.some(function (item) {
      return item.matchId === match.matchId;
    });
    if (gone) {
      endActiveConversation();
      return;
    }
    // state.active carries the freshest copy of the same conversation.
    showNoMessages(state.active);
  }

  /**
   * Where a delivery carries on from what is already on screen: the index of
   * its first message not yet drawn, or -1 when it does not carry on at all.
   *
   * "Carries on from", not "starts with". The Firestore adapter delivers the
   * newest LIVE_MESSAGE_WINDOW (200) messages, so past that length every new
   * message slides the window and the delivery starts somewhere INSIDE what is
   * drawn. This used to demand that it start with the first message drawn, so
   * a slid window read as history changing: every bubble was rebuilt, any text
   * the reader had selected went with them, and every message from the other
   * side in the window was announced as new. Measured in firebase mode: one
   * new message in a 205-message conversation was announced as "100 new
   * messages from" its sender. The demo adapter delivers everything, so it
   * never slid.
   * @param {Object[]} messages a delivery, oldest first
   * @returns {number}
   */
  function continuationOf(messages) {
    const shown = state.rendered;
    if (!shown.length || !messages.length) return -1;
    let from = -1;
    for (let i = 0; i < shown.length; i += 1) {
      if (shown[i].id === messages[0].id) {
        from = i;
        break;
      }
    }
    if (from === -1) return -1;
    // Everything drawn from there on has to be where the delivery has it.
    const overlap = shown.length - from;
    if (messages.length < overlap) return -1;
    for (let j = 0; j < overlap; j += 1) {
      if (messages[j].id !== shown[from + j].id) return -1;
    }
    return overlap;
  }

  /**
   * Take off the log each message still marked pending among the first
   * `count` drawn, which a delivery that carries on from below them has left
   * out, with any day separator that is left with nothing under it. The
   * rest of what is drawn stays as it was.
   *
   * A pending message's 'Sending…' is put right only by a delivery that has
   * it, and this one does not: the window has slid past it, or the server
   * refused it and the SDK took it back. Either way a reload would not draw
   * it, so one the window has slid past is taken off even if the server
   * takes it later. The rules refuse a message dated more than a day before
   * the server's clock (recentStampOk in firestore.rules), so one held in an
   * open page for a day, or sent from a clock more than a day slow, sorts
   * above what the other person has written since, and where nothing in the
   * conversation is older, its take-back is a delivery that starts below it,
   * at their message. Kept, it said 'Sending…' for good, above a later reply,
   * with its words back in the box as well. The demo adapter never marks a
   * message pending.
   * @param {number} count how many drawn messages, from the top, the delivery
   *   leaves out
   * @returns {void}
   */
  function dropLeftOutPending(count) {
    if (count <= 0) return;
    const nodes = $$('.msg', dom.log);
    // From the bottom up, so the indexes still to visit stay where they were.
    for (let k = count - 1; k >= 0; k -= 1) {
      if (!state.rendered[k].pending || !nodes[k]) continue;
      const above = nodes[k].previousElementSibling;
      const below = nodes[k].nextElementSibling;
      dom.log.removeChild(nodes[k]);
      state.rendered.splice(k, 1);
      if (above && above.classList.contains('chat-day') && !(below && below.classList.contains('msg'))) {
        dom.log.removeChild(above);
      }
    }
  }

  /**
   * Paint a delivery from ZC.store.listenMessages. A delivery that carries on
   * from what is on screen has its tail appended and nothing else touched —
   * not the reader's scroll position, not what they have selected — but for
   * one thing: a message still marked pending that it leaves out is taken
   * off (see dropLeftOutPending). The rest of what it leaves out, what a slid
   * window drops off its far end, stays drawn: the reader may be in the
   * middle of reading it. Firebase mode orders by stamp, so there a message
   * stamped before one already drawn arrives above it, if it is in the window
   * at all, and the log is drawn again: a send held for a day reaches the
   * other person's page that way, and one made from a slow clock reaches
   * this one.
   * @param {Object[]} list ascending messages: all of them in demo mode, the
   *   newest LIVE_MESSAGE_WINDOW in firebase mode
   * @returns {void}
   */
  function renderMessages(list) {
    if (!state.active || !dom.log) return;
    const messages = Array.isArray(list) ? list : [];

    // Nothing to show is the ambiguous case: leave the log exactly as it is
    // until confirmEmptyThread() has established whether this match still
    // exists, then let it paint the openers or close the pane.
    if (!messages.length) {
      state.firstPaint = false;
      confirmEmptyThread(state.active);
      return;
    }

    const stick = state.firstPaint || isNearBottom();

    // Can we extend what is already rendered, or has history changed under us?
    const next = continuationOf(messages);
    let added = [];
    if (next !== -1) {
      dropLeftOutPending(state.rendered.length - next);
      // The drawn copies of the overlap are swapped for this delivery's, since
      // the same message can come back changed: sent, where it was sending.
      // `refreshStamps` below redraws every stamp from these.
      state.rendered = state.rendered.slice(0, state.rendered.length - next).concat(messages.slice(0, next));
      added = messages.slice(next);
      added.forEach(appendMessage);
    } else {
      // Even a real rebuild announces only what was not on screen before it,
      // and of that, nothing stamped at or before a message that was on
      // screen and that this delivery leaves out. A window that loses
      // messages from its middle, as one does while its conversation is
      // deleted, is filled again from below, with messages older than all it
      // held, and each such delivery was drawn as history that had changed,
      // with what it brought announced as new. Measured in round 31 against
      // the emulators, ending a conversation of 450 messages with it open on
      // both people's pages: the page ending it said "44 new messages from"
      // the other person and then "3 new messages from" them, and the other
      // page said "New message from" the person ending it for 44 old
      // messages, one at a time, and wrote markRead for each, which the rules
      // refuse once the match has gone. unmatch now deletes oldest first, so
      // that its deletes never fill a window from below (deleteMatchMessages
      // in data-store.js), but a page that has not loaded this round's code
      // still deletes in id order.
      //
      // A window takes a message from below only in place of one it lost,
      // so whether a message not drawn before came from below or is new is
      // told by what the delivery leaves out, not by the stamps of what it
      // keeps: a new message can reach the window late, stamped before what
      // has been written since, from a phone that held the send with no
      // connection while its owner wrote from a laptop, or from a phone whose
      // clock is slow. Measured against the emulators, the rule this
      // replaced, nothing stamped at or before the oldest message its author
      // had on screen, said nothing for the held send in 4 runs of 4 and for
      // the slow clock's in 5 of 5, and while a page without this round's
      // code deleted a conversation in id order, it announced an old message
      // whose author had nothing on screen, in 3 runs of 3. And "newer than
      // the newest message on screen" said nothing for a reply stamped 300 ms
      // before the message this page had just drawn as sent, as two people
      // writing at once can stamp it. A stamp equal to the newest one left
      // out counts as before it: a message from below can carry the stamp of
      // the one it replaces, and a new message carries it only by matching,
      // to the millisecond, the oldest message of a full window, the one it
      // pushed off the bottom.
      const seen = {};
      const kept = {};
      messages.forEach(function (message) { kept[message.id] = true; });
      // The newest stamp of a message that was on screen and is not in this
      // delivery.
      let gone = -Infinity;
      state.rendered.forEach(function (message) {
        seen[message.id] = true;
        const at = Date.parse(message.createdAt);
        if (!kept[message.id] && isFinite(at) && at > gone) gone = at;
      });
      fill(dom.log, null);
      state.rendered = [];
      state.lastDay = null;
      messages.forEach(appendMessage);
      added = messages.filter(function (message) {
        return !seen[message.id] && !(Date.parse(message.createdAt) <= gone);
      });
    }

    refreshStamps();
    if (stick) scrollToBottom();

    // Anything that arrived from the other side is worth saying out loud, and
    // worth clearing the unread counter for while the tab is in front.
    const incoming = added.filter(function (message) { return message.from !== state.me.uid; });
    if (!state.firstPaint && incoming.length) {
      const name = nameOf(state.active.other);
      announce(incoming.length === 1
        ? 'New message from ' + name + ': ' + incoming[incoming.length - 1].text
        : incoming.length + ' new messages from ' + name + '.');
      if (document.visibilityState === 'visible') {
        // A new message landing is a reason to ask about a refused counter
        // again (see markRead). The clear itself is the live list's to make:
        // the sender stores the message and only then raises the count
        // (sendMessage), so the list delivers the count after this, and
        // `onViews` clears it; or before it, as it did for a reader whose
        // browser came back online with a message waiting, and `onViews` has
        // cleared it already. Forced here as well, the write came before the
        // count it was meant to clear and changed nothing, and each message
        // read here cost its reader two writes: round 31 measured 59 to the
        // match for 30 messages against the emulators, 29 of them
        // acknowledged as changing nothing, where 30 cleared every one. A
        // list that is not live delivers no count, so it is forced then, as
        // it always was.
        state.readRefused = null;
        markRead(!listLive());
      }
    }
    state.firstPaint = false;
  }

  /** Re-render the relative stamps so '4m' does not sit there all afternoon. */
  function refreshStamps() {
    // Conversation list rows: their timestamps are deliberately absent from
    // the list fingerprint, so while nothing else about the list changes this
    // is the only thing that keeps them honest.
    if (dom.list) {
      $$('.match-row', dom.list).forEach(function (row) {
        const stamp = $('.match-row-time', row);
        if (!stamp) return;
        const match = state.matches.find(function (item) {
          return item.matchId === row.dataset.matchId;
        });
        if (!match) return;
        stamp.textContent = ZC.util.timeAgo(match.lastMessageAt || match.createdAt) || '';
      });
    }

    if (!dom.log) return;
    // The day separators as well. They were labelled once, when drawn, so in
    // a conversation left open past midnight the evening's messages stayed
    // under 'Today', and the first message of the new day drew a second
    // 'Today' under them.
    $$('.chat-day', dom.log).forEach(function (chip) {
      chip.textContent = dayLabel(chip.dataset.at);
    });
    $$('.msg', dom.log).forEach(function (node, index) {
      const stamp = $('.msg-time', node);
      const message = state.rendered[index];
      if (!stamp || !message) return;
      stamp.textContent = (message.from === state.me.uid ? 'You · ' : '') + stampText(message);
    });
  }

  /* ------------------------------------------------------------------------
     8. The composer
     ------------------------------------------------------------------------ */

  /**
   * Grow the textarea with its content, up to five rows, then let it scroll.
   * Heights are set through the CSSOM because the shipped CSP forbids inline
   * style attributes.
   * @returns {void}
   */
  function autoGrow() {
    const input = dom.input;
    if (!input) return;
    const styles = window.getComputedStyle(input);
    const lineHeight = parseFloat(styles.lineHeight) || 20;
    const chrome = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0) +
      (parseFloat(styles.borderTopWidth) || 0) + (parseFloat(styles.borderBottomWidth) || 0);
    const max = Math.round(lineHeight * COMPOSER_ROWS + chrome);
    input.style.setProperty('height', 'auto');
    input.style.setProperty('height', Math.min(input.scrollHeight, max) + 'px');
  }

  /**
   * Enable the send button, and warn about the cap only when it is close.
   * Never in a conversation that has ended: a refused send puts its words back
   * in that box after `endActiveConversation` has disabled it, and its
   * `finally` comes here, which used to turn Send back on from the text alone.
   * Nor for a box that shows nothing (ZC.util.visibleText), which sendMessage
   * sends nothing from: white space, the marks that set a quote apart or a
   * direction, and the characters drawn as nothing, alone or together. Gated
   * on the text with its white space trimmed, which leaves the others
   * standing, Send was turned on by a lone U+2068 or U+2069, the pair, or a
   * zero-width space pasted alone into an empty box, and a click on it or an
   * Enter sent it, drawn as a bubble with nothing to read in it: measured on
   * 68e3c1e in the demo, at 390x844 and at 1280x800, and so it went with
   * U+200E, a soft hyphen, U+3164 or U+FE0F pasted alone.
   * @returns {void}
   */
  function syncComposer() {
    const value = dom.input ? dom.input.value : '';
    const length = value.length;
    if (dom.send) dom.send.disabled = state.sending || state.ended || !ZC.util.visibleText(value);
    if (dom.count) {
      dom.count.textContent = length + ' / ' + MESSAGE_MAX;
      show(dom.count, length >= COUNTER_FROM);
    }
  }

  /**
   * Put text in the composer (used by ?draft= and by the icebreakers) and
   * resize it to fit.
   * @param {string} text message body
   * @returns {void}
   */
  function setComposer(text) {
    if (!dom.input) return;
    dom.input.value = String(text === null || text === undefined ? '' : text).slice(0, MESSAGE_MAX);
    autoGrow();
    syncComposer();
    // Put the caret at the end so typing continues the sentence.
    try {
      const end = dom.input.value.length;
      dom.input.setSelectionRange(end, end);
    } catch (err) {
      // Some browsers refuse this on a hidden field; harmless either way.
    }
  }

  /**
   * Keep the marks that set a quote apart paired in the box, as the person
   * edits it. An opener that quotes a place puts the place's marks in the
   * box with it (buildNoMessages, and showMatchBurst in dashboard.js), and
   * they are text there that nobody sees, so an ordinary edit took one of a
   * pair and left the other: a Backspace or a Delete with the caret next to
   * one, "Israel" double-clicked, which selected the word and the U+2069
   * after it, with something typed over it, and Ctrl+Backspace there, which
   * took the word and the mark. Measured on the commit before this in the
   * demo, at 390x844 and at 1280x800, each sent the opener with the place's
   * isolate open, its bubble and its list row drawing the rest of the
   * opener inside the place, or with its U+2068 gone and the place drawn
   * out of its own direction (ZC.util.editKeepingIsolates and
   * ZC.util.pressPastIsolates say what each read).
   *
   * It is heard before the browser edits the box (`beforeinput`). A
   * Backspace or a Delete next to a mark with a partner takes the character
   * past the marks instead, so the press shows (pressPastIsolates); an edit
   * over a selection that holds one mark of a pair and not the other keeps
   * that mark (editKeepingIsolates); and what is typed next to a pair's
   * marks goes to the side of them that what it is calls for: a letter
   * written in the place's direction, or one that goes on the place's last
   * word, inside, punctuation outside, and a space where the caret is, and a
   * paste goes in as typed, its own marks left as they are
   * (typedNextToIsolates). Each is made with execCommand('insertText'),
   * which the browser keeps as one step to undo, as its own edit would have
   * been, and which sends the `input` that grows the box and turns Send on.
   *
   * What goes in is cut first to the room the box has, MESSAGE_MAX
   * characters with what it keeps (its maxlength), as the browser cuts it,
   * and a carriage return in it goes in as a line feed, as the box holds a
   * line break. Worked on whole, a long paste froze the page before the
   * browser cut it: measured at 1280x800 on fb8a229, 200,000 letters and
   * spaces pasted at the end of the opener took 9,846 ms, and 20,000
   * characters of Hebrew with the caret just before the place's U+2069 took
   * 12,779 ms (ZC.util.typedNextToIsolates). And a carriage return the box
   * then dropped put the caret one character further on for each: "a", a
   * carriage return, a line feed and "b" pasted just before the place's
   * U+2069 left the caret after the "?", where an "X" typed next went.
   *
   * How far a word or a line reaches, for Ctrl+Backspace and its kin, only
   * the browser knows, so those are let through and mended once they are
   * made, in the same step to undo (mendMarks), as is an edit the browser
   * does not let be cancelled. IME composition is left alone, and so are a
   * drag within the box and the browser's own undo and redo. What the box
   * still sends with an isolate open in it, a paste that holds one among
   * them, the bubble and the row close where they draw it
   * (ZC.util.withIsolatesClosed), as they do for what another client wrote.
   * @param {InputEvent} event beforeinput on the composer
   * @returns {void}
   */
  function keepMarksPaired(event) {
    const box = dom.input;
    state.mendFrom = null;
    if (!box || state.mending) return;
    const type = String(event.inputType || '');
    if (event.isComposing || /Composition|Drag|Drop|^history|^format/.test(type)) return;
    const value = box.value;
    const start = box.selectionStart;
    const end = box.selectionEnd;
    let text = '';
    if (type === 'insertLineBreak' || type === 'insertParagraph') text = '\n';
    else if (typeof event.data === 'string') text = event.data;
    else if (event.dataTransfer && typeof event.dataTransfer.getData === 'function') text = event.dataTransfer.getData('text/plain');
    // The box holds a line break as a line feed alone, whatever a paste
    // brings, and the helpers cut what goes in to the room the box has.
    text = text.replace(/\r\n?/g, '\n');
    let next = null;
    if (start === end) {
      if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
        next = ZC.util.pressPastIsolates(value, start, type === 'deleteContentBackward');
      } else if (type.indexOf('delete') === 0) {
        state.mendFrom = value;
        return;
      } else if (/^insert(Text|FromPaste|LineBreak|Paragraph)$/.test(type) && text) {
        next = ZC.util.typedNextToIsolates(value, start, text, MESSAGE_MAX);
      }
    } else if (type.indexOf('delete') === 0) {
      next = ZC.util.editKeepingIsolates(value, start, end, '');
    } else if (type.indexOf('insert') === 0 && type !== 'insertTranspose' && text) {
      next = ZC.util.editKeepingIsolates(value, start, end, text, MESSAGE_MAX);
    }
    if (!next) return;
    if (!event.cancelable) {
      state.mendFrom = value;
      return;
    }
    event.preventDefault();
    replaceInBox(next);
  }

  /**
   * Mend a delete keepMarksPaired let through: what it took is worked out
   * from the box's text before and after, and a mark it took whose partner
   * stayed is put back, as editKeepingIsolates puts it back for an edit over
   * a selection. Ctrl+Backspace with the caret just after the U+2069 that
   * closes the place in an opener took "Israel" and the mark, measured in
   * Chromium, and "Haifa" typed next went out with the place's isolate open.
   *
   * The delete and its mend are one step to undo: the browser's delete is
   * taken back with execCommand('undo') and the whole edit made again from
   * the text before it, in one replaceInBox. Made as a step of its own after
   * the delete, the mend was all one Ctrl+Z took back, which changed nothing
   * on screen and left the place's U+2068 with nothing to close it, measured
   * at 390x844 and at 1280x800: after Ctrl+Backspace there, one Ctrl+Z and
   * "Haifa", the bubble read "What’s the best thing about Haifa ? I keep
   * meaning to visit , אביב תל ." from the left at 1280x800, and after
   * Ctrl+Delete in front of "Israel" and one Ctrl+Z it read "What’s the best
   * thing about I keep meaning to visit , אביב תל ." there, and the row read
   * so at both sizes. Where the undo does not give back the text before the
   * delete, as when the browser has kept the delete in one step with an edit
   * before it, a redo puts the delete back and the mend is made as its own
   * step, as before.
   * @param {string} before the box's text before the delete
   * @returns {void}
   */
  function mendMarks(before) {
    const box = dom.input;
    const now = box.value;
    const at = box.selectionStart;
    const gone = before.length - now.length;
    if (gone <= 0 || box.selectionEnd !== at || before.slice(0, at) + before.slice(at + gone) !== now) return;
    const next = ZC.util.editKeepingIsolates(before, at, at + gone, '');
    if (!next) return;
    state.mending = true;
    try {
      let undone = false;
      try {
        undone = document.execCommand('undo') && box.value === before;
      } catch (err) {
        undone = false;
      }
      if (!undone && box.value !== now) {
        try {
          document.execCommand('redo');
        } catch (err) {
          // replaceInBox below makes the box hold `next` from whatever it holds.
        }
      }
    } finally {
      state.mending = false;
    }
    replaceInBox(next);
  }

  /**
   * Make the box hold `next.value`, with the caret at `next.caret`, by
   * replacing only what differs, through execCommand('insertText') so the
   * browser keeps it as one step to undo. A browser without the command gets
   * the text set directly, and the `input` the command would have sent.
   * What is replaced never starts or ends inside a character written as two
   * UTF-16 units, an emoji among them, which two emoji next to each other
   * can share the first unit of.
   * @param {{value: string, caret: number}} next what the box is to hold
   * @returns {void}
   */
  function replaceInBox(next) {
    const box = dom.input;
    const now = box.value;
    const low = function (text, at) {
      const unit = text.charCodeAt(at);
      return unit >= 0xDC00 && unit <= 0xDFFF;
    };
    let start = 0;
    while (start < now.length && start < next.value.length && now.charAt(start) === next.value.charAt(start)) start += 1;
    if (start > 0 && (low(now, start) || low(next.value, start))) start -= 1;
    let end = 0;
    while (end < now.length - start && end < next.value.length - start &&
      now.charAt(now.length - 1 - end) === next.value.charAt(next.value.length - 1 - end)) end += 1;
    if (end > 0 && (low(now, now.length - end) || low(next.value, next.value.length - end))) end -= 1;
    state.mending = true;
    try {
      if (now !== next.value) {
        const text = next.value.slice(start, next.value.length - end);
        box.setSelectionRange(start, now.length - end);
        let done = false;
        try {
          done = document.execCommand('insertText', false, text);
        } catch (err) {
          done = false;
        }
        if (!done) {
          box.setRangeText(text, start, now.length - end, 'end');
          box.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      box.setSelectionRange(next.caret, next.caret);
    } finally {
      state.mending = false;
    }
  }

  /**
   * Ask before leaving while a message is on its way. In firebase mode a send
   * made with no connection does not settle: the SDK holds the write in this
   * page's memory until the server takes it, and the composer has already been
   * cleared, so leaving the page is the one thing that loses the words outright.
   * The bubble says 'Sending…' meanwhile. The question lasts until the whole
   * send has finished, which is a little longer than the message: the
   * conversation's preview and the other side's unread count are written after
   * it, and leaving in between loses those. A report is held the same way, and
   * asks the same question while it is (see reportUser). Browsers show their
   * own wording; all this can do is ask for the prompt.
   *
   * startAsking adds it for the length of a send or a report and stopAsking
   * takes it away after, because a page with a `beforeunload` listener is
   * never kept in Firefox's back-forward cache, and this page is built to be
   * restored from it (see the `pageshow` handler). The app leaving the page
   * itself takes it away too (see the `zc:leaving` handler in `wire`).
   * @param {BeforeUnloadEvent} event the page is about to be left
   * @returns {void}
   */
  function askBeforeLeaving(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  /**
   * Ask before the page is left from now until the matching stopAsking. A send
   * and a report each ask, and both can be on their way at once: with no
   * connection each waits for it while the page goes on being used. Each adding
   * and taking away the one listener for itself would let whichever finished
   * first take the question away from the other, so they are counted, and the
   * listener goes with the last of them.
   * @returns {void}
   */
  function startAsking() {
    state.asking += 1;
    window.addEventListener('beforeunload', askBeforeLeaving);
  }

  /**
   * A send or a report that asked with startAsking has finished, whichever way.
   * @returns {void}
   */
  function stopAsking() {
    state.asking = Math.max(0, state.asking - 1);
    if (!state.asking) window.removeEventListener('beforeunload', askBeforeLeaving);
  }

  /**
   * Give the words of a failed send back to the conversation they were
   * written for, and to no other. A send settles when the store answers, and
   * in firebase mode with no connection that is whenever the connection comes
   * back, so the reader may have opened another conversation by then, and the
   * write can be refused because the first match ended meanwhile. The words
   * used to go into whichever box was open, over the draft there, under "Your
   * text is still in the box", and the next Enter sent them to the wrong
   * person.
   *
   * In their own conversation they go back in the box, ahead of anything
   * typed there since, which the box used to lose to them instead. The box
   * holds MESSAGE_MAX characters, so when the two together are longer the end
   * of the later text is cut, and the toast says so rather than claim all of
   * it is there.
   *
   * Elsewhere they wait in `state.unsent` until `openMatch` opens their
   * conversation again, and the toast names who they were for. A refusal can
   * mean that their match has ended, and then the conversation leaves the
   * list and can never be opened again. If it has already left, the toast
   * says the message was not sent and why; if it leaves later, `onViews` says
   * so then. Against the emulator the refusal arrived first and the list's
   * delivery of the ending after it, so the first toast cannot know whether
   * the conversation will last: it says where the words will be if it does,
   * and the second says what became of them if it does not. That map lives
   * in this page's memory only, and nothing about it is stored, which is why
   * the toast says "on this page".
   * @param {Object} match the MatchView the send was made in
   * @param {string} text the words that were sent
   * @returns {void}
   */
  function giveBack(match, text) {
    if (state.active && state.active.matchId === match.matchId) {
      const since = dom.input ? dom.input.value : '';
      const joined = since.trim() ? text + '\n' + since : text;
      setComposer(joined);
      // `text` was cut to MESSAGE_MAX before it was sent, so only what was
      // typed since can be past the end.
      toast(joined.length > MESSAGE_MAX
        ? 'That message could not be sent. It is back in the box, ahead of what you typed since, ' +
          'but the box holds ' + MESSAGE_MAX + ' characters, so the end of what you typed since was cut.'
        : 'That message could not be sent. Your text is still in the box.', 'error');
      announce('The message could not be sent.');
      return;
    }
    const name = nameOf(match.other);
    if (!state.matches.some(function (item) { return item.matchId === match.matchId; })) {
      sayUnsentEnded(name);
      return;
    }
    state.unsent[match.matchId] = { text: text, name: name };
    toast('Your message to ' + ZC.util.isolate(name) + ' could not be sent. Open that conversation again on this page and it will be back in its box.', 'error');
    announce('Your message to ' + name + ' could not be sent.');
  }

  /**
   * Say that the words of a failed send have nowhere left to go. Their
   * conversation has ended, so there is no box of theirs to put them back in,
   * and any other box is somebody else's. Used by `giveBack` when the
   * conversation had left the list before the refusal arrived, and by
   * `onViews` when it leaves afterwards.
   * @param {string} name who the message was for
   * @returns {void}
   */
  function sayUnsentEnded(name) {
    toast('Your message to ' + ZC.util.isolate(name) + ' was not sent: that conversation has ended.', 'error');
    announce('Your message to ' + name + ' was not sent: that conversation has ended.');
  }

  /**
   * Send whatever is in the composer. A message that shows nothing
   * (ZC.util.visibleText: white space, the marks and the characters drawn as
   * nothing) is ignored, here as well as by syncComposer, which keeps Send
   * off for it, since Enter comes here whatever Send says; anything longer
   * than the cap is trimmed to fit.
   * @returns {Promise<void>}
   */
  async function sendMessage() {
    if (state.sending || !state.active) return;
    const match = state.active;
    const text = (dom.input ? dom.input.value : '').trim().slice(0, MESSAGE_MAX);
    if (!ZC.util.visibleText(text)) return;

    state.sending = true;
    startAsking();
    setComposer('');
    if (dom.send) {
      dom.send.disabled = true;
      dom.send.setAttribute('aria-busy', 'true');
    }

    try {
      await ZC.store.sendMessage(match.matchId, state.me.uid, text);
      announce('Message sent.');
      // No refresh. The preview and the ordering live on the match document, and
      // the live list is already watching it — this used to spend one read per
      // match plus a profile for each of them on every message sent.
      if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);
    } catch (err) {
      console.warn('[zc] Message could not be sent:', err);
      // Give them their words back rather than losing them to a failed write,
      // in the conversation they were for: see giveBack.
      giveBack(match, text);
    } finally {
      state.sending = false;
      stopAsking();
      if (dom.send) dom.send.removeAttribute('aria-busy');
      syncComposer();
    }
  }

  /* ------------------------------------------------------------------------
     9. Opening and closing a conversation
     ------------------------------------------------------------------------ */

  /**
   * Live messages for the open conversation. The callback runs until
   * stopListening.
   * @param {string} matchId the conversation that is open
   * @returns {void}
   */
  function listen(matchId) {
    state.unsubscribe = ZC.store.listenMessages(matchId, function (list) {
      if (!state.active || state.active.matchId !== matchId) return;
      renderMessages(list);
    });
  }

  /** Drop the live subscription for whatever was open. */
  function stopListening() {
    if (typeof state.unsubscribe === 'function') {
      try {
        state.unsubscribe();
      } catch (err) {
        console.warn('[zc] The message listener did not unsubscribe cleanly:', err);
      }
    }
    state.unsubscribe = null;
  }

  /**
   * Clear this conversation's unread counter and repaint what depends on it.
   * The stored counter is only written when there is something to clear, or
   * when `force` says a message just landed in a thread that is already open
   * while the list is not live to bring the count it raised (see
   * renderMessages). In firebase mode each write is one Firestore bills,
   * whether or not it changes the count.
   *
   * A refusal is something this has to hear, and both adapters say it by
   * resolving `false` — neither rejects. Ignoring the answer left the row
   * drawn as read and `#unread-badge` lowered while the stored counter, and
   * the nav badge drawn from it, stayed put; coming back to the tab did not
   * ask again. The next delivery of the list carried the stored count back in
   * only for this to zero the row and write again at once, so the two went on
   * disagreeing. That delivery was the only retry, and in firebase mode the
   * refusal makes one itself — the SDK rolls the write back — so retrying on
   * it was a loop: about sixty refused writes in four seconds against the
   * emulator. Now the count goes back at once, and the conversation is not
   * asked about again until there is a reason to: the reader opening it or
   * coming back to the tab, or a new message landing.
   * @param {boolean} [force=false] write even when the local count is zero
   * @returns {Promise<void>}
   */
  async function markRead(force) {
    const match = state.active;
    if (!match || !state.me) return;
    if (!force && state.readRefused === match.matchId) return;
    const before = Math.max(0, Number(match.unread) || 0);
    const had = before > 0;
    if (had) {
      match.unread = 0;
      renderList();
    }
    if (!had && !force) return;
    let cleared = false;
    try {
      cleared = (await ZC.store.markRead(match.matchId, state.me.uid)) !== false;
    } catch (err) {
      console.warn('[zc] Could not clear the unread counter:', err);
    }
    if (cleared) {
      if (state.readRefused === match.matchId) state.readRefused = null;
      if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);
      return;
    }
    state.readRefused = match.matchId;
    // Back to what the store still says, unless a delivery has already put it
    // back with a fresher row — which is what the firebase rollback does.
    if (had && state.active === match && Number(match.unread) === 0) {
      match.unread = before;
      renderList();
    }
  }

  /**
   * Fill the chat header from the open match. The name is set apart
   * (ZC.util.isolate), so it is drawn in its own direction and the age stays
   * after it in the page's. With nothing around it, "נועה ל., 33" was drawn as
   * one right-to-left run: the age at its left, ahead of the name, and the
   * name's period between them. The box's placeholder quotes the name the
   * same way.
   * @param {Object} match the open MatchView
   * @returns {void}
   */
  function renderHead(match) {
    const other = match.other;
    const name = nameOf(other);
    const age = ageOf(other);
    if (dom.peerPhoto) {
      // The header's <img> stays from one conversation to the next, so its
      // error listener is set rather than added: the stand-in it puts there
      // is the one of whoever it shows now. And photoFallback acts only while
      // the picture is broken, so an error still to be fired for the last
      // link is not taken for this one's.
      dom.peerPhoto.onerror = ZC.util.photoFallback(other);
      dom.peerPhoto.setAttribute('src', ZC.util.photoOf(other));
      dom.peerPhoto.setAttribute('alt', '');
    }
    if (dom.peerName) dom.peerName.textContent = ZC.util.isolate(name) + (age === null ? '' : ', ' + age);

    const bits = [];
    const active = activeText(other);
    if (active) bits.push(active);
    const matched = ZC.util.fmtDate(match.createdAt);
    if (matched) bits.push('matched ' + matched);
    if (dom.peerMeta) dom.peerMeta.textContent = bits.join(' · ');
    if (dom.menu) dom.menu.setAttribute('aria-label', 'Options for your conversation with ' + name);
    if (dom.input) dom.input.setAttribute('placeholder', 'Message ' + ZC.util.isolate(nameOf(other)) + '…');

    // The people drawn for this site are the companions, who do write back.
    const companion = !!ZC.util.portraitOf(other.uid);
    if (dom.real) {
      dom.real.classList.toggle('hidden', !companion);
      dom.real.replaceChildren.apply(dom.real, companion ? [
        name + ' doesn\'t answer in this demo. ',
        ZC.util.el('a', { text: 'Chat with ' + name + ', an AI character who writes back', attrs: { href: 'chat.html?with=' + encodeURIComponent(other.uid) } }), '.'
      ] : []);
    }
  }

  /**
   * Put focus inside the conversation that was just opened, so the pane swap
   * is not a dead end. The composer is the target because it is what somebody
   * opening a conversation came to do, and because the live region has already
   * announced whose conversation it is — the context is not lost by landing on
   * the input rather than the header.
   *
   * This used to be one line at the end of openMatch(), guarded by isWide().
   * Both halves of that guard were the wrong way round. It fired on a phone
   * never — and a phone is where the list is *replaced* by the conversation,
   * so focus was left on a row that is no longer on screen, or on <body> once
   * the repaint removed it. And on a desktop it fired always, including when
   * the page was merely restoring `?m=` from the address bar, which drops the
   * caret into a text field because of a link somebody followed.
   *
   * @param {boolean} [fromUser] true when a person activated a row; a
   *   conversation restored from the URL is left alone deliberately
   * @returns {void}
   */
  function focusConversation(fromUser) {
    if (!fromUser) return;
    if (dom.input && typeof dom.input.focus === 'function') dom.input.focus();
  }

  /**
   * Open a conversation: swap the panes, subscribe to its messages, clear the
   * unread counter and, when a person asked for it, hand focus to the composer.
   *
   * That last part is not decoration. Opening a conversation repaints the left
   * pane, which destroys the row the click came from — so without this, focus
   * falls to <body> and a keyboard user is silently returned to the top of the
   * document, several tab stops from the conversation they just opened. On a
   * phone it is worse: the list is replaced by the conversation, so the pane
   * they are now looking at is the one place their focus is not. closeMatch()
   * has always put focus back on the row it came from; this is the other half
   * of that pair, and the JSDoc here described it long before the code did.
   *
   * Only on a real gesture. The same function restores a conversation named by
   * `?m=` on load, and stealing focus into a text field because of a URL is a
   * different bug: it opens the on-screen keyboard nobody asked for and moves
   * the page out from under whoever followed the link.
   *
   * @param {string} matchId the match to open
   * @param {boolean} [fromUser] true when a person activated a row, rather than
   *   the page restoring a conversation from the address bar
   * @returns {void}
   */
  function openMatch(matchId, fromUser) {
    const match = state.matches.filter(function (item) { return item.matchId === matchId; })[0];
    if (!match) {
      toast('That conversation is not available any more.', 'warn');
      closeMatch();
      return;
    }
    if (state.active && state.active.matchId === matchId) {
      applyPanes();
      focusConversation(fromUser);
      return;
    }

    stopListening();
    // Before anything else: if the previous conversation was ended under the
    // reader, its composer was disabled, and opening ANOTHER one straight from
    // the list — the desktop layout keeps the list beside the thread, so that is
    // one click — never undid it. Only `closeMatch` did, and this path does not
    // go through it. The next conversation opened with a textarea nobody could
    // type into and nothing on screen to say why.
    reopenComposer();
    state.active = match;
    state.rendered = [];
    state.lastDay = null;
    state.firstPaint = true;
    fill(dom.log, null);

    renderHead(match);
    renderList();
    applyPanes();
    syncUrl(matchId);

    // A draft handed over by the match burst goes in before anything else can
    // steal the composer. Otherwise, the words of a send to this conversation
    // that failed while it was not the one open (see giveBack). The two never
    // meet: a draft is only still waiting when `firstViews` opens the
    // conversation `?m=` names, the one it was written for, before anything
    // can have been sent. It used to wait for the first conversation opened,
    // whichever that was (see firstViews).
    if (state.draft) {
      setComposer(state.draft);
      state.draft = null;
    } else {
      const unsent = state.unsent[matchId];
      delete state.unsent[matchId];
      setComposer(unsent ? unsent.text : '');
    }

    // Live messages, until stopListening.
    listen(matchId);

    // Opening a conversation is a reason to try a refused counter again.
    state.readRefused = null;
    markRead();
    announce('Conversation with ' + nameOf(match.other) + ' opened.');
    focusConversation(fromUser);
  }

  /**
   * The other side ended this conversation while it was open.
   *
   * Not `closeMatch()`, and the difference is three measured harms. `closeMatch`
   * calls `setComposer('')`, which silently destroys a half-written reply for
   * something the person did not do. It then tries to put focus back on the row
   * they came from — a row that by definition no longer exists, so focus falls
   * to `<body>`. And it leaves a live composer aimed at a match whose message
   * write the rules will now refuse.
   *
   * So: keep the header, keep what they typed, stop the listener, say what
   * happened, and disable sending. Back or Escape closes it normally from there,
   * and opening another conversation from the list replaces it; both go through
   * `reopenComposer`.
   * @returns {void}
   */
  function endActiveConversation() {
    if (!state.active || state.ended) return;
    state.ended = true;
    stopListening();
    state.rendered = [];
    state.lastDay = null;
    if (dom.log) {
      fill(dom.log, null);
      // The same `.empty` block the openers use, so it inherits styling that
      // already exists rather than introducing a class the CSS has never heard
      // of — which `tests/static.test.js` would only catch in markup, not here.
      dom.log.appendChild(el('div', { class: 'empty', attrs: { id: 'chat-ended' } }, [
        el('span', { class: 'empty-icon', text: '🚪', attrs: { 'aria-hidden': 'true' } }),
        el('h3', { text: 'This conversation has ended' }),
        // The first name is set apart, as the header's name is (see
        // buildMessage). With nothing around it, the "נ." of "נ. כהן" was
        // drawn with its period first, at its right, where its reader starts.
        el('p', {
          text: ZC.util.isolate(shortNameOf(state.active.other)) + ' is no longer matched with you, so ' +
            'nothing more can be sent here. What you had typed is still in the box.'
        })
      ]));
    }
    if (dom.send) dom.send.disabled = true;
    if (dom.input) dom.input.disabled = true;
    toast('That conversation has ended.', 'warn');
    announce('That conversation has ended.');
  }

  /**
   * Undo what `endActiveConversation` did to the composer. Every way of leaving
   * an ended conversation goes through here — closing it, or opening another —
   * so there is one place that knows what "not ended" means.
   * @returns {void}
   */
  function reopenComposer() {
    state.ended = false;
    if (dom.input) dom.input.disabled = false;
  }

  /**
   * Close the open conversation and go back to the list.
   * @param {boolean} [keepFocus=false] skip moving focus (used when unmatching)
   * @returns {void}
   */
  function closeMatch(keepFocus) {
    const had = state.active;
    reopenComposer();
    stopListening();
    state.active = null;
    state.rendered = [];
    state.lastDay = null;
    state.firstPaint = true;
    fill(dom.log, null);
    setComposer('');
    renderList();
    applyPanes();
    syncUrl(null);
    if (had && !keepFocus) {
      // Send focus back to the row they came from, so the pane swap is not a
      // dead end for keyboard users. Matched by dataset rather than a selector
      // so no id ever has to be escaped.
      const row = $$('.match-row', dom.list || document).filter(function (node) {
        return node.dataset.matchId === had.matchId;
      })[0];
      if (row && typeof row.focus === 'function') row.focus();
    }
  }

  /**
   * Keep relative stamps fresh for as long as the page is up: the list's rows
   * as much as an open conversation's bubbles. It used to start when a
   * conversation opened and stop when one closed or ended, so a list loaded
   * with no `?m=` — or returned to with Back — had nothing rewriting its stamps
   * at all, and their fingerprint leaves them out on purpose. Started once by
   * `boot`, stopped only by `teardown`, and started again by `pageshow`.
   * @returns {void}
   */
  function startStampTicker() {
    if (stampTimer) return;
    stampTimer = window.setInterval(function () {
      if (document.visibilityState === 'visible') refreshStamps();
    }, STAMP_TICK_MS);
  }

  function stopStampTicker() {
    if (!stampTimer) return;
    window.clearInterval(stampTimer);
    stampTimer = null;
  }

  /* ------------------------------------------------------------------------
     10. The overflow menu
     ------------------------------------------------------------------------ */

  /** Build (once) the TF-IDF corpus the profile view's reasons are scored on. */
  function ensureCorpus() {
    if (state.corpus) return state.corpus;
    if (!ZC.matching || typeof ZC.matching.buildCorpus !== 'function') return null;
    try {
      const docs = state.matches
        .map(function (match) { return match.other; })
        .filter(Boolean)
        .concat([state.me]);
      state.corpus = ZC.matching.buildCorpus(docs);
    } catch (err) {
      console.warn('[zc] Could not build the scoring corpus:', err);
      state.corpus = null;
    }
    return state.corpus;
  }

  /**
   * Their card as it appears in the deck, plus the reasons behind the score.
   * Everything here is user-authored, so everything here is inserted as text.
   * @param {Object} match the open MatchView
   * @returns {HTMLElement}
   */
  function buildProfileCard(match) {
    const other = match.other;
    const p = prof(other);
    const name = nameOf(other);
    const age = ageOf(other);

    // Scored as the deck scores. When one of the deck's hard filters fails,
    // they are matched all the same, so the card is scored again with those
    // filters set aside: the engine stops at the first that fails and returns
    // no score or reasons at all. The distance limits are kept unless distance
    // is what fails, because they also shape the distance term: on the demo
    // seed, with Devin paused, his card keeps the 58.8% it has unpaused, and
    // would read 59% with the limits opened too. The viewer's own filters are
    // named only when they are a cause. This used to print the engine's
    // "Not shown — …" on a card that is being shown, and blame "your current
    // filters" for a change only the other person had made: pausing Discover,
    // which Settings promises leaves existing matches where they are, or
    // narrowing their own age range.
    let result = null;
    let yoursToo = false;
    try {
      if (ZC.matching && typeof ZC.matching.scoreCandidate === 'function') {
        const opts = { corpus: ensureCorpus(), adaptive: adaptiveRanking() };
        result = ZC.matching.scoreCandidate(state.me, other, opts);
        if (result.hardFail) {
          const mine = ZC.matching.scoreCandidate(state.me, withoutFilters(other), opts).hardFail;
          yoursToo = mine === 'gender' || mine === 'age' || mine === 'distance';
          result = ZC.matching.scoreCandidate(withoutFilters(state.me, true), withoutFilters(other, true), opts);
          if (result.hardFail === 'distance') {
            result = ZC.matching.scoreCandidate(withoutFilters(state.me), withoutFilters(other), opts);
          }
        }
      }
    } catch (err) {
      console.warn('[zc] Could not score this profile:', err);
    }

    const card = el('article', { class: 'swipe-card' }, [
      el('img', {
        class: 'swipe-photo',
        attrs: { src: ZC.util.photoOf(other, 'card'), alt: '', draggable: 'false', decoding: 'async' },
        on: { error: ZC.util.photoFallback(other, 'card') }
      }),
      el('div', { class: 'swipe-gradient', attrs: { 'aria-hidden': 'true' } })
    ]);

    // The compatibility ring, only when the score is real.
    if (result && !result.hardFail) {
      const score = Math.round(Number(result.score) || 0);
      const band = ZC.matching.compatibilityLabel(result.score);
      const ring = el('span', { class: 'match-score-ring' }, [
        el('span', { class: 'match-score-value', text: String(score) })
      ]);
      ring.style.setProperty('--pct', String(ZC.util.clamp(score, 0, 100)));
      card.appendChild(el('span', {
        class: 'match-score',
        attrs: { title: band.label + ' — ' + score + '% compatible' }
      }, [ring, el('span', { text: 'match' })]));
    }

    // The name and the bio are drawn in their own direction, as the bubbles
    // are (see buildMessage). The name has a span of its own, as in the
    // profile preview, so the age stays after it in the page's direction.
    const info = el('div', { class: 'swipe-info' }, [
      el('h3', { class: 'swipe-name' }, [
        el('span', { text: name, attrs: { dir: 'auto' } }),
        age === null ? null : el('span', { class: 'swipe-age', text: String(age) })
      ])
    ]);

    // The pills of the location label and the pronouns hold nothing but what
    // they wrote, so each is drawn in its own direction too, as on the deck's
    // card (see buildCard in dashboard.js): with the page's left-to-right,
    // "תל אביב, Israel" read "Israel , תל אביב" from the right, and "היא /
    // she" read "she / היא", at 390x844 and at 1280x800. Each gets a pill only
    // when it shows something (ZC.util.visibleText): stored as U+001F alone,
    // which the store reads as a space, each drew a pill 25px wide holding the
    // space, at both sizes, and so did U+200F alone, which the store keeps.
    const meta = el('div', { class: 'swipe-meta' });
    if (p.location && ZC.util.visibleText(p.location.label)) {
      meta.appendChild(el('span', { class: 'pill', text: String(p.location.label), attrs: { dir: 'auto' } }));
    }
    if (ZC.util.visibleText(p.pronouns)) meta.appendChild(el('span', { class: 'pill', text: String(p.pronouns), attrs: { dir: 'auto' } }));
    const active = activeText(other);
    if (active) meta.appendChild(el('span', { class: 'pill', text: '⚡ ' + active }));
    if (meta.childNodes.length) info.appendChild(meta);

    if (typeof p.bio === 'string' && p.bio.trim()) {
      info.appendChild(el('p', { class: 'swipe-bio', text: p.bio.trim(), attrs: { dir: 'auto' } }));
    }

    const interests = Array.isArray(p.interests) ? p.interests : [];
    if (interests.length) {
      info.appendChild(el('div', { class: 'swipe-tags' }, interests.map(function (slug) {
        const tag = tagOf(slug);
        return el('span', { class: 'swipe-tag', text: (tag.emoji ? tag.emoji + ' ' : '') + tag.label });
      })));
    }
    card.appendChild(info);

    const parts = [card];

    // Why the engine put the two of you together, in the same words the deck uses.
    const reasons = result && Array.isArray(result.reasons) ? result.reasons : [];
    if (reasons.length) {
      parts.push(el('div', { class: 'reasons' }, reasons.map(function (reason) {
        return el('p', { class: 'reason' }, [
          el('span', { class: 'reason-icon', text: reason.icon || '•', attrs: { 'aria-hidden': 'true' } }),
          el('span', { text: reason.text || '' })
        ]);
      })));
    }
    if (result && !result.hardFail && typeof ZC.matching.explain === 'function') {
      parts.push(el('p', { class: 'text-muted', text: ZC.matching.explain(result) }));
    }
    if (yoursToo) {
      parts.push(el('p', {
        class: 'field-hint',
        text: 'You are already matched, so this stays open — but your current filters would no longer put them in your deck.'
      }));
    }

    return el('div', { class: 'stack stack-sm' }, parts);
  }

  /**
   * Show their full card in a dialog. It takes only a fresh Enter (see
   * ZC.ui.modal), as the menu that opens it does (see openMenu): it opens
   * during the press of an Enter on the menu's "View profile", where the
   * menu puts the focus, with the focus on its own Close, so the first repeat
   * of that Enter held a moment too long pressed Close. Measured in demo mode
   * on the matches page, at 390x844 and at 1280x800, with an offer to block
   * waiting behind the menu: the repeat 500 ms after the press clicked Close
   * (a click counted 0), the card shut before anybody had read it, and the
   * offer opened in its place and took the repeats after that.
   * @param {Object} match the open MatchView
   * @returns {Promise<void>}
   */
  async function viewProfile(match) {
    if (!ZC.ui || typeof ZC.ui.modal !== 'function') return;
    await ZC.ui.modal({
      title: ZC.util.isolate(nameOf(match.other)),
      body: buildProfileCard(match),
      actions: [{ id: 'close', label: 'Close', variant: 'primary' }],
      freshEnter: true
    });
  }

  /**
   * How a dialog that ends a match names the conversation that goes: "this
   * conversation" while it is the one open, and "your conversation with them"
   * while it is not. A report held for the connection offers the block when
   * it settles (see offerBlock), and by then another conversation can be the
   * one open, which the block leaves alone; "this conversation" named that
   * one.
   * @param {Object} match the MatchView that is ending
   * @returns {string}
   */
  function whichConversation(match) {
    return state.active && state.active.matchId === match.matchId
      ? 'this conversation'
      : 'your conversation with them';
  }

  /**
   * Unmatch, and block them as well when asked, once the unmatch has landed
   * (see below). Both are confirmed, and both are described honestly before
   * they happen.
   * @param {Object} match the MatchView to end: the open one, or the one a
   *   report was about, which need not be open by the time the report
   *   settles (see offerBlock)
   * @param {boolean} alsoBlock true to add them to `blocked` as well
   * @returns {Promise<void>}
   */
  async function endMatch(match, alsoBlock) {
    const name = nameOf(match.other);
    // The name as the lines below quote it (see buildMessage).
    const quoted = ZC.util.isolate(name);
    const question = alsoBlock
      ? 'Blocking ' + quoted + ' removes ' + whichConversation(match) + ' and keeps the two of you out of each other\'s decks from now on. This cannot be undone from here.'
      : 'Unmatching removes this conversation for both of you. You will not see ' + quoted + ' in your deck again, and this cannot be undone.';

    const ok = ZC.ui && typeof ZC.ui.confirm === 'function'
      ? await ZC.ui.confirm(question, {
        title: alsoBlock ? 'Block ' + quoted + '?' : 'Unmatch ' + quoted + '?',
        confirmLabel: alsoBlock ? 'Block and unmatch' : 'Unmatch',
        variant: 'danger'
      })
      : false;
    if (!ok) return;

    // The unmatch goes first even when both were asked for: a block is
    // permanent and has no undo anywhere in the app, so it must never be the
    // half that lands on its own.
    //
    // When the other person's end lands a moment before this one, the
    // unmatch resolves as one asked for once the match has gone (data-store.js
    // unmatch), and the block follows it as it follows any end: the match is
    // gone either way. It used to reject. Measured in round 31 with both
    // people choosing "Block and unmatch" at once, against the emulators at
    // 1280x800: the slower page said "That did not go through. Please try
    // again." and saved no block, in 4 of 4 tries. e2e/specs/10-firebase runs
    // one such end: this page's unmatch held after its pass while the other
    // person's end is landed as the emulator's owner.
    //
    // The conversation stops listening first, if it is the one open. The
    // unmatch deletes its messages under it, and the deletes reached this
    // page as deliveries: measured in round 31 against the emulators with
    // 450 messages, five deliveries, two of which had it say "44 new
    // messages from" the other person and then "3 new messages from" them
    // (see renderMessages), with markRead written for each. Nothing it could
    // deliver now is worth drawing: the conversation closes once the unmatch
    // answers. One the unmatch fails is still there, so it listens again, if
    // it is still the one open.
    const open = !!state.active && state.active.matchId === match.matchId;
    if (open) stopListening();
    try {
      await ZC.store.unmatch(match.matchId, state.me.uid);
    } catch (err) {
      console.warn('[zc] Could not end the match:', err);
      if (open && state.active && state.active.matchId === match.matchId && !state.ended && !state.unsubscribe) {
        listen(match.matchId);
      }
      toast('That did not go through. Please try again.', 'error');
      return;
    }

    state.matches = state.matches.filter(function (item) { return item.matchId !== match.matchId; });
    state.corpus = null;
    // Their conversation closes if it is the one open, and no other does. A
    // block offered by a report held for the connection can be accepted with
    // somebody else's conversation open, and this closed whichever was.
    // Measured with a report held, another conversation opened and a reply
    // typed in it, and both confirmations accepted once the report was filed,
    // at 390x844 and at 1280x800, against the emulators and in demo mode: that
    // conversation closed, `?m=` went and the reply was gone from its box.
    if (state.active && state.active.matchId === match.matchId) closeMatch(true);
    renderList();
    renderLikes(true);
    if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);

    if (alsoBlock) {
      try {
        // The list is re-read rather than taken from the copy this page booted
        // with: another tab may have blocked someone since, and the store
        // replaces arrays wholesale instead of merging them.
        const fresh = await ZC.store.getUser(state.me.uid);
        if (fresh) state.me = fresh;
        const blocked = Array.isArray(state.me.blocked) ? state.me.blocked.slice() : [];
        if (blocked.indexOf(match.otherUid) === -1) blocked.push(match.otherUid);
        const updated = await ZC.store.updateUser(state.me.uid, { blocked: blocked });
        if (updated) state.me = updated;
      } catch (err) {
        console.warn('[zc] Could not block after unmatching:', err);
        toast('You are no longer matched with ' + quoted + ', but the block did not save — they can turn up in your deck again.', 'warn');
        announce(name + ' unmatched. The block did not save.');
        return;
      }
    }

    toast(alsoBlock ? quoted + ' is blocked and the match is gone.' : 'You are no longer matched with ' + quoted + '.', 'success');
    announce(alsoBlock ? name + ' blocked.' : name + ' unmatched.');
  }

  /**
   * Show that a report is waiting for the connection: ZC.app.whileOffline's
   * `place` for the notice it makes (see reportUser). The notice used to go in
   * the toast host, over the page, and with no timer it stayed on whatever was
   * under it for as long as the connection was gone. Measured against the
   * emulators with the browser offline: on a 390x844 phone that was the
   * composer, so the box could not be pressed and Send could not be clicked,
   * and with the conversation's menu open, four of its five buttons; at
   * 800x1000, the menu's own button. In the page, it takes room of its own
   * and covers nothing. The messages give up the room, so a conversation that
   * was at its newest message is kept there. The notice is moved with the
   * panes and has no role of its own, so the status line says it. That line
   * is outside both panes: inside the conversation's, which a phone hides
   * while the list shows, a notice shown again at the top of the list was
   * said to no screen reader.
   * @param {HTMLElement} notice the notice whileOffline made
   * @returns {void}
   */
  function sayHeld(notice) {
    if (!dom.held) dom.held = el('div', { class: 'held-notes stack stack-sm', attrs: { id: 'held-notes' } });
    const pinned = !!state.active && isNearBottom();
    dom.held.appendChild(notice);
    placeHeld();
    if (pinned) scrollToBottom();
    announce(notice.textContent);
  }

  /**
   * Report the other person: a reason picker, optional detail, and a clear
   * note that the report is kept for review. Offers block-and-unmatch after.
   * @param {Object} match the active MatchView
   * @returns {Promise<void>}
   */
  async function reportUser(match) {
    if (!ZC.ui || typeof ZC.ui.modal !== 'function') return;
    const name = nameOf(match.other);
    // The name as the lines below quote it (see buildMessage).
    const quoted = ZC.util.isolate(name);
    const el = ZC.util.el;

    // Reasons and labels come from the store's single closed list, so the
    // dialog can never drift from what the validation (and the rules) accept.
    const reasons = Array.isArray(ZC.store.REPORT_REASONS) ? ZC.store.REPORT_REASONS : [];

    let details = '';
    const select = el('select', {
      class: 'select',
      attrs: { 'aria-label': 'Reason for the report' }
    }, reasons.map(function (reason) {
      return el('option', { text: reason.label || reason.slug, attrs: { value: reason.slug } });
    }));
    const textarea = el('textarea', {
      class: 'textarea',
      attrs: {
        rows: '3',
        maxlength: '500',
        placeholder: 'Anything that helps review this (optional)',
        'aria-label': 'More detail about the report (optional)',
        // The box takes the direction of what is typed in it, as the
        // composer does (matches.html).
        dir: 'auto'
      },
      on: { input: function (event) { details = event.target.value; } }
    });
    const body = el('div', { class: 'stack stack-sm' }, [
      el('p', { text: 'Tell us what is wrong with this profile or conversation. Reports are kept for review and cannot be seen by ' + quoted + '.' }),
      select,
      textarea
    ]);

    const choice = await ZC.ui.modal({
      title: 'Report ' + quoted,
      body: body,
      actions: [
        { id: 'cancel', label: 'Cancel', variant: 'ghost' },
        { id: 'send', label: 'Send report', variant: 'danger' }
      ]
    });
    if (choice !== 'send') return;

    // The dialog has closed by now, and in firebase mode with no connection the
    // filing does not settle: the SDK holds the write in this page's memory
    // until the server takes it, as it does a message. Measured against the
    // emulators with the browser offline, nothing on the page changed for as
    // long as the connection was gone, 40 seconds in one run: no toast, no
    // offer to block, nothing in the status line. Leaving asked nothing and
    // threw the report away, and nothing ever said it had not been filed;
    // staying, it was filed about 60 ms after the connection came back. So the
    // report asks before the page is left for as long as it is on its way, as a
    // held message does, and says what it is waiting for while the browser is
    // offline, in the page rather than over it (see sayHeld). The browser's
    // word is all the page has on the connection: with the server out of reach
    // and the browser saying it is online, nothing is said, and leaving still
    // asks.
    startAsking();
    try {
      const filing = ZC.store.reportUser(state.me.uid, match.otherUid, select.value, details);
      // The notice is not the filing. It sat in this try with nothing of its
      // own around it, so a notice that threw had the catch below say the
      // report could not be filed while the filing was still on its way, and
      // left the filing's own answer with nothing to hear it. Its failure is
      // only logged, and the filing is awaited whatever became of it.
      try {
        if (ZC.app && typeof ZC.app.whileOffline === 'function') {
          ZC.app.whileOffline(filing, 'You are offline. Your report about ' + quoted +
            ' is waiting for the connection to come back. Keep this page open until it is filed.', sayHeld);
        }
      } catch (noticeErr) {
        console.warn('[zc] Could not say that the report is waiting for the connection.', noticeErr);
      }
      const filed = await filing;
      toast(filed && filed.duplicate
        ? 'You already reported ' + quoted + ' — it is in the review queue.'
        : 'Thanks — the report has been filed.', 'success');
      announce('Report filed.');
    } catch (err) {
      // No `return` here, deliberately. A failed filing is the case where the person
      // most needs the other half of this flow: blocking is the protective action they
      // can take themselves, and it does not depend on the report landing. Returning
      // early meant the one person whose report did NOT go through was also the one
      // denied the block — in both storage modes, since the Firestore adapter rejects
      // on a refused write too.
      console.error('[zc] Could not file the report.', err);
      toast('The report could not be filed, but you can still block them.', 'error');
    } finally {
      stopAsking();
    }

    // Most people who report also want distance; offer it without forcing it.
    await offerBlock(match, name);
  }

  /**
   * Offer to block someone just reported, once every offer made before it has
   * been answered and the block it led to made. Two reports held for the
   * connection settle together when it comes back, and each offered the block
   * at once. Measured in demo mode with both held at the store and let go
   * together: both dialogs opened, and their focus traps fought until the page
   * threw (see ZC.ui.modal). Taken one at a time by the dialog alone, the
   * offer accepted first was followed by the other person's offer, and its own
   * confirmation came after that. So an offer waits for the one before it
   * and for the confirmation and the block that accepting it leads to (see
   * endMatch). Each person gets an offer of their own, rather than one folded
   * into the first: a block is permanent and confirmed on its own, and one
   * answer would have decided it for both. The next offer opens during the
   * press that answers this one, so an offer takes only a fresh Enter: the
   * first repeat of an Enter held on the first of two offers turned the
   * second down before anybody had read it (see ZC.ui.modal).
   * @param {Object} match the reported MatchView
   * @param {string} name their name as the page shows it
   * @returns {Promise<void>}
   */
  function offerBlock(match, name) {
    // The name as the lines below quote it (see buildMessage).
    const quoted = ZC.util.isolate(name);
    const turn = Promise.resolve(state.offering).then(async function () {
      const alsoBlock = ZC.ui && typeof ZC.ui.confirm === 'function'
        ? await ZC.ui.confirm('Also block ' + quoted + ' and remove ' + whichConversation(match) + '?', {
          title: 'Block ' + quoted + '?',
          confirmLabel: 'Block and unmatch',
          variant: 'danger',
          freshEnter: true
        })
        : false;
      if (alsoBlock) await endMatch(match, true);
    });
    // The next offer waits for this one whichever way it ends.
    state.offering = turn.catch(function () {});
    return turn;
  }

  /**
   * The ⋯ menu. It is a dialog rather than a dropdown so it inherits the
   * shared focus trap, Escape handling and mobile sizing for free. It takes
   * only a fresh Enter (see ZC.ui.modal): it opens during the press of an
   * Enter on ⋯ with the focus on its "View profile", so the repeats of that
   * Enter held a moment too long went on through the card it opens, and
   * back to ⋯ once the card had shut (see viewProfile). Measured in round
   * 29, with the focus handed back to ⋯ by an offer that an Enter held on
   * it turned down: the 60 repeats after that press pressed ⋯, View profile
   * and the card's Close in turn, 20 times over. The repeats now stop at
   * the menu, as they stop at the card.
   * @returns {Promise<void>}
   */
  async function openMenu() {
    const match = state.active;
    if (!match || !ZC.ui || typeof ZC.ui.modal !== 'function') return;
    const name = nameOf(match.other);

    const choice = await ZC.ui.modal({
      title: ZC.util.isolate(name),
      body: 'Read their full card, report a problem, or end the conversation. Blocking also keeps the two of you out of each other\'s decks.',
      actions: [
        { id: 'close', label: 'Close', variant: 'ghost' },
        { id: 'report', label: 'Report', variant: 'danger' },
        { id: 'block', label: 'Block and unmatch', variant: 'danger' },
        { id: 'unmatch', label: 'Unmatch', variant: 'danger' },
        { id: 'profile', label: 'View profile', variant: 'primary' }
      ],
      freshEnter: true
    });

    if (choice === 'profile') await viewProfile(match);
    else if (choice === 'report') await reportUser(match);
    else if (choice === 'unmatch') await endMatch(match, false);
    else if (choice === 'block') await endMatch(match, true);
  }

  /* ------------------------------------------------------------------------
     11. Loading
     ------------------------------------------------------------------------ */

  /**
   * Silent background refresh of the conversation list: new matches, new
   * previews, new unread counts. Never touches the open chat's messages —
   * the listener owns those.
   * @returns {Promise<void>}
   */
  function onViews(views) {
    if (!state.me) return;
    state.matches = (Array.isArray(views) ? views : []).slice().sort(byActivity);
    state.corpus = null;

    // Keep pointing at the same conversation, with its refreshed preview.
    if (state.active) {
      const still = state.matches.filter(function (item) {
        return item.matchId === state.active.matchId;
      })[0];
      if (still) {
        state.active = still;
        state.ended = false;
        renderHead(still);
        // The open thread is read by definition while it is on screen.
        if (document.visibilityState === 'visible') markRead();
      } else if (!state.ended) {
        endActiveConversation();
      }
    }

    // The words of a failed send kept for a conversation that has now left
    // the list can never go back in its box (see giveBack). Say that the
    // message was not sent, rather than leave the words waiting where nothing
    // can reach them.
    Object.keys(state.unsent).forEach(function (matchId) {
      if (state.matches.some(function (item) { return item.matchId === matchId; })) return;
      const name = state.unsent[matchId].name;
      delete state.unsent[matchId];
      sayUnsentEnded(name);
    });

    // A delivery is proof the list is live, whichever subscription brought it.
    // The error used to be cleared only in `firstViews`, which runs once per
    // page — so a list that loaded, lost its stream, and came back on focus
    // painted its fresh rows underneath an error panel that never went away:
    // `renderList` hides the list whenever `state.error` is set.
    if (state.gotFirst && state.error) {
      state.error = null;
      announce('Your matches are back.');
    }
    if (!state.gotFirst) firstViews();
    renderList();
  }

  /**
   * The first delivery, which is what `load()` used to be.
   *
   * `?m=` is resolved HERE and nowhere else, and the ordering is the reason: a
   * deep link resolved against a list that has not arrived finds nothing, calls
   * `syncUrl(null)`, and destroys a perfectly good link with nothing left to
   * retry.
   * @returns {void}
   */
  function firstViews() {
    state.gotFirst = true;
    state.loading = false;
    state.error = null;
    stopListDeadline();
    announce(state.matches.length
      ? state.matches.length + (state.matches.length === 1 ? ' match' : ' matches') + ' loaded.'
      : 'You have no matches yet.');

    const wanted = ZC.util.qs('m');
    if (wanted) {
      const known = state.matches.filter(function (item) { return item.matchId === wanted; })[0];
      if (known) openMatch(wanted);
      else {
        toast('That conversation is not available any more.', 'warn');
        syncUrl(null);
        applyPanes();
      }
    } else {
      applyPanes();
    }
    // The opener in `?draft=` came with that `?m=`: the match burst builds it
    // from what the viewer shares with that one person, and the `openMatch`
    // above is the one place it may go. When the conversation was not in the
    // list's first delivery, because the match was ended in another tab or by
    // the other person before the link was followed, the draft stayed in
    // `state.draft` for whichever conversation was opened next. Measured in
    // demo mode: the opener written for one match was in the next
    // conversation's box with Send live, and one Enter sent it to that other
    // person. Whether or not it went in above, it does not outlive the first
    // delivery.
    state.draft = null;

    // The panel's first draw sorts with the copy of the account the guard
    // read just before the list was asked for (see renderLikes). Once the
    // page has said the list failed, a first delivery can come any time after
    // that read: late, on the subscription the deadline gave up on, or on the
    // one "Try again" or a return to the tab opens. So its draw reads the
    // account again first. In demo mode, with the list failing before it
    // delivered anything and the age range narrowed to 18 meanwhile, the
    // panel drawn for "Try again" sent all nine likers to Discover, where a
    // load of the page sent them to Settings; so did the panel drawn for a
    // delivery that landed after the page had said the list could not load.
    // Only "Try again" sets the page waiting for a first delivery again (see
    // load), so a first delivery after the panel has been drawn always
    // follows a failure.
    //
    // The other case is a page put away before its first delivery. The
    // back-forward cache can hand it back any time later, with no failure
    // said, because `teardown` stops the deadline; its first delivery then
    // comes on the subscription it kept through the cache (see teardown),
    // and its draw reads the account again too. Measured in full Chromium
    // with the cache on and the first delivery held back, as one still on
    // its way is: the page was left for Settings in the same tab, the range
    // narrowed to 18 there and Back pressed, and the page handed back sent
    // all nine likers to Discover, where a load sent them to Settings, in
    // demo mode; against the emulators, with the range narrowed straight into
    // users/{uid} while the page was on Settings, it sent all three to
    // Discover where a load sent them to Settings. The flag is set as the
    // page is put away (see teardown), not as it is shown again: a restore
    // fires `visibilitychange` before `pageshow`, and in demo mode the first
    // delivery of the subscription the page used to open again there drew
    // the panel in between, as a first delivery that lands as the page is
    // handed back can.
    renderLikes(state.listFailed || state.putAway);
  }

  /**
   * The stream died. Say so, rather than showing an empty list.
   *
   * The URL is deliberately left alone: `?m=` still names a conversation the
   * retry may well be able to open, and clearing it would throw that away.
   * @param {Error} err whatever the store reported
   * @returns {void}
   */
  function onListError(err) {
    // Release the handle. The store reports this once and the stream is over, so
    // holding a dead subscription makes `subscribeList` a no-op — and with that,
    // coming back to the tab cannot recover, leaving the retry button as the only
    // way out of a failure the browser may already have fixed.
    listStop = null;
    reportListFailure(err || new Error('The conversation list stopped.'));
  }

  /**
   * The first delivery is taking too long — which is NOT the same thing.
   *
   * The subscription here is alive and merely slow, so the handle is kept: a
   * return to the tab must not open a second stream alongside the first, and a
   * delivery that arrives late still clears this and paints.
   * @returns {void}
   */
  function onListDeadline(err) {
    reportListFailure(err);
  }

  /** Paint the failed state and say so, however the list came to fail. */
  function reportListFailure(err) {
    console.error('[zc] The conversation list stopped:', err);
    state.loading = false;
    state.error = err;
    state.listFailed = true;
    stopListDeadline();
    renderList();
    announce('Your matches could not load. Use the Try again button.');
  }

  /**
   * Subscribe to the live conversation list. Idempotent.
   * @returns {void}
   */
  function subscribeList() {
    if (listStop || !state.me) return;
    listStop = ZC.store.listenMatchViews(state.me.uid, onViews, onListError);
    startListDeadline();
  }

  /** Drop the subscription, if there is one. */
  function unsubscribeList() {
    if (!listStop) return;
    const stop = listStop;
    listStop = null;
    stop();
  }

  /**
   * Whether the list is live: subscribed, its first delivery in, and no
   * failure said since. While it is, the list brings `onViews` each count the
   * other side raises, or a later one, and `onViews` clears the open
   * conversation's while the tab is in front (and `onVisible` once it is in
   * front again).
   * @returns {boolean}
   */
  function listLive() {
    return !!listStop && state.gotFirst && !state.error;
  }

  /**
   * Say something if the first delivery never arrives.
   *
   * Soft on purpose: a delivery that lands after the deadline is still the first
   * list, so it clears the error, paints, and still opens `?m=`. And when the
   * browser already knows it is offline there is nothing to wait for — with no
   * offline persistence configured, `onSnapshot` simply never delivers, and the
   * page would stare at a skeleton for twelve seconds where the fetch it
   * replaces failed at once.
   * @returns {void}
   */
  function startListDeadline() {
    stopListDeadline();
    if (state.gotFirst) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onListDeadline(new Error('This browser is offline.'));
      return;
    }
    // The twelve-second path itself is NOT pinned by a check, and saying so is
    // better than implying otherwise: the only way to reach it is to wait twelve
    // seconds, twice, which is a third of the browser suite's runtime for one
    // assertion. What IS pinned is everything it shares with the offline
    // short-circuit above — that a failure is reported, painted, and does not
    // release a subscription that is still alive — plus that the short-circuit
    // exists at all, which is the case a user actually hits.
    listDeadline = window.setTimeout(function () {
      listDeadline = null;
      if (state.gotFirst) return;
      onListDeadline(new Error('The conversation list did not arrive.'));
    }, FIRST_DELIVERY_MS);
  }

  function stopListDeadline() {
    if (!listDeadline) return;
    window.clearTimeout(listDeadline);
    listDeadline = null;
  }

  /**
   * Open the conversation list, or re-open it after a failure.
   *
   * Everything that used to happen here — painting, announcing, opening `?m=` —
   * now happens on the first delivery instead, in `firstViews`. It has to: this
   * function no longer has a list to work from, and resolving a deep link
   * against a list that has not arrived is how a valid `?m=` gets thrown away.
   * @returns {void}
   */
  function load() {
    unsubscribeList();
    state.loading = true;
    state.error = null;
    state.corpus = null;
    state.gotFirst = false;
    renderList();
    applyPanes();
    subscribeList();
  }

  /* ------------------------------------------------------------------------
     12. Wiring and boot
     ------------------------------------------------------------------------ */

  /** Re-read unread state whenever the tab comes back to the foreground. */
  function onVisible() {
    if (document.visibilityState !== 'visible') return;
    // Idempotent, and here rather than on a timer: a page whose stream died
    // while it was in the background needs its subscription back, and so
    // does one whose `teardown` released it. A tab the back-forward cache
    // hands back has kept its own (see teardown).
    subscribeList();
    if (state.active) {
      // A person looking at the conversation again is the retry a refused
      // counter waits for; see markRead.
      state.readRefused = null;
      markRead();
    }
  }

  /**
   * Release the message listener, the subscription and the timers: all of
   * them when the page is unloaded, and only the timers when the
   * back-forward cache keeps it.
   * @param {PageTransitionEvent} [event] the `pagehide`
   * @returns {void}
   */
  function teardown(event) {
    // Until the list's first delivery, the copy of the account the guard
    // read is only as old as the page's wait for the list, which the
    // deadline keeps short: past it the page says the list failed, and the
    // first draw reads the account again. The deadline stops here, and the
    // back-forward cache may hand the page back much later, so that draw
    // reads it again too (see firstViews). A page put away after its first
    // delivery comes back with the panel it had: the list's later
    // deliveries draw no panel (onViews), so a change saved elsewhere while
    // it was away is taken up by the next draw the page makes by itself (an
    // unmatch or a block here, "Try again", a plan switch), as round 29 left
    // it. Measured by round 30's review with the cache on and the range
    // narrowed elsewhere while the page was away: Discover 3 where a load
    // showed Settings 3, at 390x844 and at 1280x800. Reading the account
    // again on every return would cost a read of users/{uid} each Back, on
    // Premium, for a sort that only a change saved elsewhere makes wrong.
    if (!state.gotFirst) state.putAway = true;
    stopStampTicker();
    stopListDeadline();
    // A page the back-forward cache keeps (`persisted`) keeps the open
    // conversation's listener and the list: an idle listener costs nothing
    // (docs/ARCHITECTURE.md §7), and dropping them here paid for the whole
    // conversation again. The SDK holds what a listener has read in memory
    // only, and lets it go with the last listener on the query, so the one
    // `pageshow` opened again was a new query with nothing to resume from,
    // and Firestore billed every message in its window. Measured by round 31
    // in full Chromium with the cache on, against the emulators, with a
    // conversation of 200 messages open: a load cost 211 reads, and each Back
    // from Profile 203, the window's 200 among them, or 200 with nothing
    // changed while the page was away. Kept, a Back cost 4, the one message
    // written meanwhile among them, and 0 with nothing changed. With in-app
    // notifications off no badge holds the list's stream, and dropping it
    // billed the conversations that had not changed as well: a Back to a
    // conversation of 20 cost 26 reads, and 3 with both kept. Keeping them
    // kept the page out of the cache no more often: every one of those Backs
    // was handed back by it, and with the browser suite's proxy holding the
    // Listen channel open for up to 600 s, where the suite closes it after
    // 5 s, the page was handed back after 30 s away and evicted after 70 s
    // (NetworkRequestTimeout), kept or dropped alike. The timers stop either
    // way, and `pageshow` starts them again.
    if (event && event.persisted) return;
    stopListening();
    unsubscribeList();
  }

  /**
   * "Try again", from wherever the page failed.
   *
   * A list that started and then failed is opened again with `load()`. A page
   * that never started has no profile for `load()` to subscribe as, and its
   * guard cannot simply be asked again: requireProfile rejects when the
   * profile could not be read while the browser is online and no read is out
   * (auth.js), and asked a second time it rejects at once, reading nothing,
   * even once the store is reachable again. Loading the page afresh restores
   * the session, which reads the profile again; it also asks again for the
   * scripts a page that "did not all load" is missing.
   * @returns {void}
   */
  function retry() {
    if (state.me) load();
    else window.location.reload();
  }

  /**
   * One press, one action, on Send, Back and the openers. Holding a key makes
   * the operating system send its keydown again, many times a second, with
   * `repeat` set, and Chromium clicks a focused button again on every
   * repeated Enter.
   * A dialog gives the focus back to the button that had it as it opened, so
   * the repeats of an Enter held on the dialog pressed that button. Measured
   * in demo mode, with a held report's offer to block opening while a reply
   * typed in somebody else's conversation waited: with the focus on Send, an
   * Enter held on the offer or on its confirmation's "Block and unmatch" sent
   * the reply, at 390x844 and at 1280x800; with the focus on Back, at
   * 390x844, it closed the conversation and emptied its box. With the focus
   * on an opener, in a conversation nobody had written in yet, the first
   * repeat pressed it and put the opener in the box over the reply, which
   * was gone: at both sizes, on the offer and on the confirmation, in demo
   * mode and, on the confirmation, against the emulators. The repeats are
   * swallowed, as the deck swallows them.
   * @param {KeyboardEvent} event keydown on a button
   * @returns {void}
   */
  function onePress(event) {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
  }

  /** Wire every control on the page exactly once, once the guard has let it in. */
  function wire() {
    if (dom.back) dom.back.addEventListener('click', function () { closeMatch(); });
    if (dom.menu) {
      dom.menu.addEventListener('click', function () { openMenu(); });
      // .chat-head is a plain flex row; push the ⋯ button to its far end.
      // Inline style attributes are CSP-blocked, but CSSOM writes are allowed.
      dom.menu.style.setProperty('margin-left', 'auto');
    }

    if (dom.form) {
      dom.form.addEventListener('submit', function (event) {
        event.preventDefault();
        sendMessage();
      });
    }

    if (dom.input) {
      dom.input.addEventListener('beforeinput', keepMarksPaired);
      dom.input.addEventListener('input', function () {
        if (state.mendFrom !== null && !state.mending) {
          const before = state.mendFrom;
          state.mendFrom = null;
          mendMarks(before);
        }
        autoGrow();
        syncComposer();
      });
      dom.input.addEventListener('keydown', function (event) {
        // Enter sends, Shift+Enter starts a line. IME composition is left alone.
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        // Only a fresh press sends. A repeat is not one, by the rule the deck
        // keeps (dashboard.js), and it is still prevented above, so a held
        // Enter does not fill the box with new lines either. A dialog gives
        // the focus back to what had it as it opened, and a held report's
        // offer to block opens while the reader may be writing somewhere else,
        // so the repeats of an Enter held on that dialog came here once it had
        // closed. Measured with a reply typed in somebody else's conversation,
        // at 390x844 and at 1280x800: an Enter held on the confirmation's
        // "Block and unmatch" blocked the reported person and its repeats sent
        // the reply, in demo mode and against the emulators; held on the
        // offer, which opens on Cancel, it turned the block down and its
        // repeats sent the reply.
        if (event.repeat) return;
        sendMessage();
      });
    }

    // One press, one action, on Send and Back too (see onePress).
    if (dom.send) dom.send.addEventListener('keydown', onePress);
    if (dom.back) dom.back.addEventListener('keydown', onePress);

    // Escape backs out of a conversation on a phone, where the list is hidden,
    // but not an Escape something else has already acted on. A dialog removes
    // its backdrop as it closes on Escape, before the event bubbles here, so
    // the backdrop check alone let one keypress close the dialog and then the
    // conversation behind it, unsent reply and all. ZC.ui.modal now stops that
    // event; this guard holds for any other handler that consumes an Escape.
    // Nor a repeat, which is not a fresh press, by the rule the deck keeps
    // (dashboard.js). The repeats of an Escape held down on a dialog come once
    // the dialog has closed, and go where the focus went back to, on the page:
    // measured at 390x844 in demo mode, an Escape held on the conversation's
    // menu closed the menu, and its repeats then closed the conversation and
    // discarded its unsent reply, on dabb5c1 as well.
    document.addEventListener('keydown', function (event) {
      if (event.defaultPrevented || event.repeat) return;
      if (event.key !== 'Escape' || !state.active || isWide()) return;
      if ($('.modal-backdrop')) return;
      closeMatch();
    });

    // Keep the panes right when the window is resized across the breakpoint.
    if (wideQuery) {
      if (typeof wideQuery.addEventListener === 'function') wideQuery.addEventListener('change', applyPanes);
      else if (typeof wideQuery.addListener === 'function') wideQuery.addListener(applyPanes);
    }

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    // The question a held send asks is for the person. auth.js and app.js say
    // `zc:leaving` just before the app itself leaves: for the sign-in page when
    // the account signed out or changed in another tab, and for the landing
    // page after this page's own Sign out. Either way the account the send was
    // made as has gone, and with it signed out the SDK went on holding the
    // write even once the connection was back, so the send's `finally` did not
    // come to take the question away. It stopped both of those, and every
    // later way off the page, with the conversation still on screen. A held
    // report asks the same question for the same account, so it goes too, and
    // so does the count of what was asking (see startAsking).
    window.addEventListener('zc:leaving', function () {
      state.asking = 0;
      window.removeEventListener('beforeunload', askBeforeLeaving);
    });

    window.addEventListener('pagehide', teardown);
    // `pagehide` tears the subscription down and the back-forward cache can
    // restore this document without re-running any of the boot path, so the
    // page needs somewhere to pick it up again. There was no `pageshow` handler
    // anywhere in this app before; the twenty-second poll was covering for it.
    //
    // `teardown` drops FOUR things and this put back ONE. The list came back
    // and the open conversation did not: a restored document still holds
    // `state.active`, but `state.unsubscribe` went with the teardown, so the
    // chat log froze for good — no inbound message, and not even the reader's
    // own — while the list beside it kept updating and `markRead` kept clearing
    // the unread count for messages they could not see. Re-entering the
    // conversation restores the message listener; the stamp ticker is started
    // again below whether or not a conversation is open, since it belongs to
    // the page rather than to any one conversation.
    // `stopListDeadline` needed nothing while this subscribed again:
    // `subscribeList` starts the deadline, and it returns early once the
    // first delivery has landed.
    //
    // Since round 31 a `pagehide` that puts the page in the cache stops the
    // timers and nothing else (see teardown), so a restore has the timers to
    // put back, and the list's deadline with them. Opening the conversation
    // again is left for a page whose `teardown` released its listener, and
    // subscribing again for one whose list was let go, by `teardown` or by a
    // stream that died (onListError): every restore round 31 measured
    // followed a `pagehide` with `persisted` set, and the checks that
    // dispatch the two events by hand reach the rest.
    window.addEventListener('pageshow', function (event) {
      // All of this runs ONLY for a genuine back-forward restore, and the
      // `persisted` flag is the only thing that says so. `pageshow` also fires
      // on every ordinary load, and `openMatch` resets the thread and the
      // composer — so ungated, this wiped the opener the match burst had just
      // pre-filled and two e2e checks went red.
      //
      // `subscribeList` was left ungated, as idempotent, and on an ordinary
      // load it was while the page's scripts ran before DOMContentLoaded: the
      // list boot had opened was still open at `pageshow`. loader.js runs them
      // after it, and `pageshow` waits for them (docs/ARCHITECTURE.md §2), so
      // a list that had already failed by then was opened again by this, a
      // retry nobody asked for: the e2e list that fails at once said it could
      // not load and then took that back. On an ordinary load, boot opens the
      // list; coming back to the tab (`onVisible`) and "Try again" retry it.
      if (!event || !event.persisted) return;
      // A list the page kept through the cache still has its subscription,
      // and the deadline `teardown` stopped starts again, as it did when this
      // subscribed again, unless the page already says the list failed;
      // `startListDeadline` returns at once if the first delivery has landed.
      if (listStop) {
        if (!state.error) startListDeadline();
      } else {
        subscribeList();
      }

      // Idempotent, and needed even with no conversation open: the list's own
      // relative stamps go stale without it.
      startStampTicker();
      // Not an ended conversation: it has no listener to put back, and its
      // match has left the list, so re-opening it found nothing and closed it,
      // emptying the box it had just said it would keep. Nor one whose
      // listener the page kept through the cache (see teardown): that listener
      // hears what was written while the page was away, and opening the
      // conversation again paid for its whole window.
      if (state.active && !state.ended && !state.unsubscribe) {
        const id = state.active.matchId;
        // A restored page is the same document, box and all, and `openMatch`
        // resets the composer, so what was in it is put back afterwards.
        const typed = dom.input ? dom.input.value : '';
        // Cleared first, or `openMatch`'s same-conversation short-circuit
        // returns before it re-subscribes.
        state.active = null;
        openMatch(id, false);
        if (typed && state.active && state.active.matchId === id) setComposer(typed);
      }
    });
  }

  /**
   * Start the page: require a finished profile, then load the matches.
   * @returns {Promise<void>}
   */
  async function boot() {
    // Wired here rather than in `wire()`, which runs only once the guard has
    // let the page in: the two failures below show this button too, and it
    // did nothing at all after them.
    if (dom.listRetry) dom.listRetry.addEventListener('click', function () { retry(); });
    if (!ZC.auth || typeof ZC.auth.requireProfile !== 'function' || !ZC.store) {
      state.loading = false;
      state.error = new Error('The app scripts did not all load.');
      renderList();
      return;
    }
    try {
      // Redirects (and never resolves) when signed out or still onboarding,
      // and waits while offline for a profile it could not read; see
      // ZC.app.whileOffline, which says so meanwhile.
      const guard = ZC.auth.requireProfile();
      if (ZC.app && typeof ZC.app.whileOffline === 'function') {
        ZC.app.whileOffline(guard, 'You are offline. Your matches are waiting for the connection to come back.');
      }
      const me = await guard;
      if (!me) return;
      state.me = me;
      if (typeof ZC.auth.onChange === 'function') ZC.auth.onChange(onAccountDoc);
      // Read the draft before the URL is rewritten by the first openMatch().
      state.draft = ZC.util.qs('draft');
      wire();
      syncComposer();
      startStampTicker();
      await load();
    } catch (err) {
      console.error('[zc] The matches page could not start:', err);
      state.loading = false;
      state.error = err;
      renderList();
    }
  }

  // app.js resolves this once the DOM and the first auth state are settled.
  if (ZC.app && typeof ZC.app.onReady === 'function') {
    ZC.app.onReady(function () { return boot(); });
  } else {
    boot();
  }
})();
