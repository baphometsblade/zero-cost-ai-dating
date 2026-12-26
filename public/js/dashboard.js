/* ==========================================================================
   Zero Cost AI Dating — the Discover deck
   The core screen: rank everyone locally with ZC.matching, stack the top three
   results, and let people act on them by drag, by button or by keyboard —
   all three paths run through the same commit function, so they can never
   drift apart.

   Nothing here talks to Firebase directly: candidates, swipes, daily limits
   and the learning write-back all go through ZC.store.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // This file is the dashboard's page script; on any other page there is no
  // deck to build. utils.js is always loaded first per the shared script block.
  const stackEl = document.getElementById('deck-stack');
  if (!stackEl) return;
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] dashboard.js needs js/utils.js to be loaded first.');
    return;
  }
  // Tolerate being loaded twice.
  if (stackEl.dataset.zcDeck === '1') return;
  stackEl.dataset.zcDeck = '1';

  const el = ZC.util.el;
  const $ = ZC.util.$;
  const $$ = ZC.util.$$;

  /* ------------------------------------------------------------------------
     1. Constants
     ------------------------------------------------------------------------ */

  const CANDIDATE_LIMIT = 60;      // how many profiles to pull per load
  const STACK_SIZE = 3;            // cards rendered at once (one live, two behind)
  const CARD_REASONS = 3;          // explanations printed on the card itself
  const CARD_TAGS = 6;             // interest chips printed on the card
  const STAMP_PX = 60;             // drag distance before a stamp appears
  const COMMIT_PX = 110;           // drag distance that commits the swipe
  const COMMIT_VELOCITY = 0.5;     // px/ms flick that commits regardless of distance
  const MAX_ROTATION_DEG = 18;     // cap on the card's tilt
  const ROTATION_PER_PX = 0.06;
  const EXIT_MS = 420;             // fallback timer for the fly-out animation
  const DRAG_SLOP_PX = 4;          // movement before a press becomes a drag

  // Human labels for the score breakdown, in the order they are shown.
  const COMPONENT_LABELS = [
    { key: 'interests', label: 'Shared interests' },
    { key: 'personality', label: 'Personality fit' },
    { key: 'bio', label: 'Bio overlap' },
    { key: 'distance', label: 'Distance' },
    { key: 'age', label: 'Age' },
    { key: 'activity', label: 'Recently active' },
    { key: 'affinity', label: 'Learned taste' }
  ];

  // Which usage counter each action spends. A pass is always free.
  const SPEND_FIELD = { like: 'likes', super: 'superLikes', pass: null };

  // Exit class and stamp for each action.
  const EXIT_CLASS = { pass: 'is-gone-left', like: 'is-gone-right', super: 'is-gone-up' };
  const STAMP_CLASS = { pass: 'stamp-nope', like: 'stamp-like', super: 'stamp-super' };
  const ACTION_VERB = { pass: 'Passed on', like: 'Liked', super: 'Super liked' };

  /* ------------------------------------------------------------------------
     2. Page furniture and state
     ------------------------------------------------------------------------ */

  const statusEl = document.getElementById('deck-status');
  const usageEl = document.getElementById('usage-hint');
  const bannerEl = document.getElementById('limit-banner');
  const bannerTextEl = document.getElementById('limit-text');
  /**
   * Speaks for the banner as it goes up, and again only if what it says has
   * changed under it; see `updateLimitBanner`.
   */
  const bannerStatusEl = document.getElementById('limit-status');
  /** The local day the budgets on screen were read for; see `watchDay`. */
  let budgetDay = null;
  /**
   * The day the counters behind the likes budget on screen are filed under,
   * as the store answered the read that budget came from: this device's own
   * day, or the day after it when the record is already filed under that
   * later day, by another device of the account that is on it or by this
   * device before its clock was put back. Both reads that hand the deck a
   * likes budget say it: `refreshBudgets`'s, and the one `commit` makes
   * before a like. The banner counts down to its end (see `msToMidnight`),
   * and the banner's region says which midnight that is, naming the day
   * when it is the later one (see `backAt`).
   */
  let countedDay = null;
  /** The wake-up `watchDay` set for the next local midnight. */
  let dayTimer = null;
  const detailsEl = document.getElementById('deck-details');
  const detailsBodyEl = document.getElementById('details-body');
  const buttons = {
    rewind: document.getElementById('btn-rewind'),
    pass: document.getElementById('btn-pass'),
    super: document.getElementById('btn-super'),
    like: document.getElementById('btn-like'),
    info: document.getElementById('btn-info'),
    shortcuts: document.getElementById('btn-shortcuts')
  };

  const state = {
    me: null,            // my UserDoc
    queue: [],           // ranked Result[] — queue[0] is the live card
    history: [],         // committed swipes, newest last (drives rewind)
    budget: {},          // cached canSpend() answers per usage field
    loading: true,
    error: null,
    busy: false,         // a commit or rewind is mid-flight
    detailsOpen: false,
    burst: null,         // the open .match-burst overlay, if any
    modalOpen: false,    // a ZC.ui modal owned by this page is open
    countdown: null      // interval id for the limit countdown
  };

  /** Whether the visitor asked for less movement. Checked live, not cached. */
  function reduceMotion() {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /**
   * Say something in the deck's live region. Screen-reader users get the same
   * feedback the animation gives everyone else.
   * @param {string} message sentence to announce
   * @returns {void}
   */
  function announce(message) {
    if (!statusEl) return;
    statusEl.textContent = message || '';
  }

  /** Toast helper that survives utils.js being absent. */
  function toast(message, kind) {
    if (ZC.ui && typeof ZC.ui.toast === 'function') ZC.ui.toast(message, kind || 'info');
  }

  /* ------------------------------------------------------------------------
     3. Profile helpers
     ------------------------------------------------------------------------ */

  /** The `profile` sub-document, always an object. */
  function prof(doc) {
    return (doc && doc.profile && typeof doc.profile === 'object') ? doc.profile : {};
  }

  /**
   * Display name, never empty. A line of ours that is drawn and quotes it
   * sets it apart (ZC.util.isolate), as the lines on the matches page do; the
   * deck's live region (announce) is not drawn, and quotes it as it is. With
   * nothing around it, "נועה ל." had its period drawn first, at its right,
   * where its reader starts, in the toasts that say a rewind put the card
   * back, that a rewind was refused, that a rewind went through while the
   * rest of the update did not and that a decision on record stands, in the
   * one that says a second match is waiting, and in the match burst's "You
   * and … both said yes", at 390x844 and at 1280x800.
   *
   * A name of nothing but the marks the store keeps, or of other characters
   * drawn as nothing, is "Someone", as an empty one is (ZC.util.visibleText):
   * written past the store as two U+200F, the card's name was drawn 0px
   * wide, at 390x844 and at 1280x800, and its label read ", 29. 60% match",
   * and so did two U+200B or two U+3164.
   */
  function nameOf(doc) {
    const name = doc && typeof doc.displayName === 'string' ? doc.displayName.trim() : '';
    return ZC.util.visibleText(name) ? name : 'Someone';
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
   * A profile's interests, the ones we have in common first so the most
   * relevant chips survive the cap.
   * @param {Object} result a ZC.matching result
   * @returns {string[]} interest slugs
   */
  function orderedInterests(result) {
    const own = Array.isArray(prof(result.profile).interests) ? prof(result.profile).interests : [];
    const shared = (result.shared && Array.isArray(result.shared.interests)) ? result.shared.interests : [];
    const seen = Object.create(null);
    const out = [];
    shared.concat(own).forEach(function (slug) {
      if (typeof slug !== 'string' || !slug || seen[slug]) return;
      seen[slug] = true;
      out.push(slug);
    });
    return out;
  }

  /**
   * 'Active just now' / 'Active 4h ago' / 'Active on 5 Mar', or '' when the
   * profile has never been seen. timeAgo() switches to a date past a week, and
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

  /** 'Less than a km away' / '4 km away', or '' when there is no distance. */
  function distanceText(result) {
    if (typeof result.distanceKm !== 'number' || !isFinite(result.distanceKm)) return '';
    if (prof(result.profile).showDistance === false) return '';
    if (result.distanceKm < 1) return 'Less than a km away';
    return Math.round(result.distanceKm) + ' km away';
  }

  /* ------------------------------------------------------------------------
     4. Card rendering
     ------------------------------------------------------------------------ */

  /**
   * Build one swipe card. Every string that came from a profile is inserted as
   * text — the card is entirely user-authored content.
   * @param {Object} result a ZC.matching result
   * @param {number} index position in the stack (0 is the live card)
   * @returns {HTMLElement} the .swipe-card element
   */
  function buildCard(result, index) {
    const doc = result.profile;
    const name = nameOf(doc);
    const age = ageOf(doc);
    const p = prof(doc);
    const score = Math.round(Number(result.score) || 0);
    const band = ZC.matching && typeof ZC.matching.compatibilityLabel === 'function'
      ? ZC.matching.compatibilityLabel(result.score)
      : { label: 'Match', tone: 'good' };

    // No explicit role: ARIA does not allow group on <article>, and the
    // element's own article role already reads as one composite thing and
    // takes the aria-label naming it.
    const card = el('article', {
      class: 'swipe-card',
      dataset: { uid: result.uid || '' },
      attrs: {
        'aria-label': name + (age === null ? '' : ', ' + age) + '. ' + score + '% match — ' + band.label + '.',
        tabindex: index === 0 ? '0' : '-1'
      }
    });
    if (index > 0) card.setAttribute('aria-hidden', 'true');

    // Photo (a demo profile's bundled portrait, or a generated avatar, when
    // they have not linked one, or the one they linked does not load: see
    // photoFallback in utils.js) and the scrim that keeps the text on top of
    // it readable.
    card.appendChild(el('img', {
      class: 'swipe-photo',
      attrs: { src: ZC.util.photoOf(doc, 'card'), alt: '', draggable: 'false', decoding: 'async' },
      on: { error: ZC.util.photoFallback(doc, 'card') }
    }));
    card.appendChild(el('div', { class: 'swipe-gradient', attrs: { 'aria-hidden': 'true' } }));

    // Compatibility ring. --pct drives the conic gradient; CSP allows setting
    // custom properties from script but not a style attribute.
    const ring = el('span', { class: 'match-score-ring' }, [
      el('span', { class: 'match-score-value', text: String(score) })
    ]);
    ring.style.setProperty('--pct', String(ZC.util.clamp(score, 0, 100)));
    card.appendChild(el('span', {
      class: 'match-score',
      attrs: { title: band.label + ' — ' + score + '% compatible' }
    }, [ring, el('span', { text: 'match' })]));

    // Drag stamps. The pointer handler reveals the one matching the gesture.
    card.appendChild(el('span', { class: 'swipe-stamp stamp-like', text: 'Like', attrs: { 'aria-hidden': 'true' } }));
    card.appendChild(el('span', { class: 'swipe-stamp stamp-nope', text: 'Nope', attrs: { 'aria-hidden': 'true' } }));
    card.appendChild(el('span', { class: 'swipe-stamp stamp-super', text: 'Super', attrs: { 'aria-hidden': 'true' } }));

    // Name, age and the quick facts. The name and the bio below are drawn in
    // their own direction, with dir="auto" (see buildMessage in matches.js).
    // With the page's left-to-right, a name written the way the seed writes
    // its names, "נועה ל.", had its period drawn first, at the right edge,
    // where a right-to-left reader starts, and a Hebrew bio read from its last
    // clause to its first. The name has a span of its own, as in the profile
    // preview, so the age stays after it in the page's direction.
    const info = el('div', { class: 'swipe-info' });
    info.appendChild(el('h3', { class: 'swipe-name' }, [
      el('span', { text: name, attrs: { dir: 'auto' } }),
      age === null ? null : el('span', { class: 'swipe-age', text: String(age) })
    ]));

    // The location label and the pronouns are what they wrote, and the pill
    // of each holds nothing else, so they are drawn in their own direction as
    // well. With the page's left-to-right, "תל אביב, Israel" read "Israel ,
    // תל אביב" from the right, where its reader starts, and pronouns written
    // right to left first, "היא / she", read "she / היא", at 390x844 and at
    // 1280x800. Pronouns in one script, "היא/שלה", read as written either
    // way: it takes both directions in them to show it.
    //
    // Each gets a pill only when it shows something (ZC.util.visibleText).
    // Pronouns and a place stored as U+001F alone, which the store reads as a
    // space, each drew a pill 26px wide holding the space, at 390x844 and at
    // 1280x800, as U+200F alone, which the store keeps, drew one holding the
    // mark.
    const meta = el('div', { class: 'swipe-meta' });
    const where = distanceText(result);
    if (where) meta.appendChild(el('span', { class: 'pill', text: '📍 ' + where }));
    if (p.location && ZC.util.visibleText(p.location.label)) {
      meta.appendChild(el('span', { class: 'pill', text: String(p.location.label), attrs: { dir: 'auto' } }));
    }
    const active = activeText(doc);
    if (active) meta.appendChild(el('span', { class: 'pill', text: '⚡ ' + active }));
    if (ZC.util.visibleText(p.pronouns)) meta.appendChild(el('span', { class: 'pill', text: String(p.pronouns), attrs: { dir: 'auto' } }));
    if (meta.childNodes.length) info.appendChild(meta);

    if (typeof p.bio === 'string' && p.bio.trim()) {
      info.appendChild(el('p', { class: 'swipe-bio', text: p.bio.trim(), attrs: { dir: 'auto' } }));
    }

    // Interest chips, shared ones first.
    const interests = orderedInterests(result).slice(0, CARD_TAGS);
    if (interests.length) {
      info.appendChild(el('div', { class: 'swipe-tags' }, interests.map(function (slug) {
        const tag = tagOf(slug);
        return el('span', { class: 'swipe-tag', text: (tag.emoji ? tag.emoji + ' ' : '') + tag.label });
      })));
    }

    // The point of the whole app: why this person, in plain English.
    const reasons = Array.isArray(result.reasons) ? result.reasons.slice(0, CARD_REASONS) : [];
    if (reasons.length) {
      info.appendChild(el('div', { class: 'reasons' }, reasons.map(function (reason) {
        return el('p', { class: 'reason' }, [
          el('span', { class: 'reason-icon', text: reason.icon || '•', attrs: { 'aria-hidden': 'true' } }),
          el('span', { text: reason.text || '' })
        ]);
      })));
    }

    card.appendChild(info);
    if (index === 0) attachDrag(card);
    return card;
  }

  /** The live card element, or null when the deck is showing another state. */
  function topCard() {
    return $('.swipe-card:not([data-exiting])', stackEl);
  }

  /** Remove everything from the stack except cards that are still flying out. */
  function clearStack() {
    $$('#deck-stack > *').forEach(function (node) {
      if (node.hasAttribute && node.hasAttribute('data-exiting')) return;
      if (node.parentNode) node.parentNode.removeChild(node);
    });
  }

  /** Put a node into the stack, ahead of any card that is still animating. */
  function placeInStack(node) {
    const exiting = $('[data-exiting]', stackEl);
    if (exiting) stackEl.insertBefore(node, exiting);
    else stackEl.appendChild(node);
  }

  /** Placeholder card shown while the deck is being ranked. */
  function renderSkeleton() {
    const frag = ZC.ui && typeof ZC.ui.skeleton === 'function'
      ? ZC.ui.skeleton(1, 'skeleton-card')
      : document.createDocumentFragment();
    const wrap = el('div', { class: 'stack stack-sm' }, [frag]);
    wrap.style.setProperty('height', '100%');
    // The bundled .skeleton-card is a fixed 320px; fill the deck instead.
    $$('.skeleton-card', wrap).forEach(function (node) {
      node.style.setProperty('height', '100%');
      node.style.setProperty('min-height', '320px');
    });
    placeInStack(wrap);
  }

  /** Nothing left to swipe: say so, and offer the two useful next steps. */
  function renderEmpty() {
    placeInStack(el('div', { class: 'empty' }, [
      el('span', { class: 'empty-icon', text: '🌤️', attrs: { 'aria-hidden': 'true' } }),
      el('h3', { text: 'That is everyone for now' }),
      el('p', {
        text: 'You have seen every profile that fits your filters. Widen your age range or distance ' +
          'to bring more people in, or check back later — the deck refills as people join and become active.'
      }),
      el('div', { class: 'row' }, [
        el('a', { class: 'btn btn-secondary', attrs: { href: 'settings.html' }, text: 'Widen my filters' }),
        el('button', {
          class: 'btn btn-ghost',
          attrs: { type: 'button' },
          text: 'Check again',
          on: { click: function () { load({ reread: true }); } }
        })
      ])
    ]));
  }

  /** Something failed. Say what, and give them one button that fixes it. */
  function renderError() {
    placeInStack(el('div', { class: 'empty' }, [
      el('span', { class: 'empty-icon', text: '⚠️', attrs: { 'aria-hidden': 'true' } }),
      el('h3', { text: 'Your deck could not load' }),
      el('p', {
        text: 'The profiles could not be read just now. Nothing has been lost — your swipes and matches ' +
          'are exactly where you left them.'
      }),
      el('button', {
        class: 'btn btn-primary',
        attrs: { type: 'button' },
        text: 'Retry',
        on: { click: function () { retry(); } }
      })
    ]));
  }

  /**
   * Try again from wherever the deck failed.
   *
   * A deck that started and then could not load runs `load()` again, and
   * reads the account first, as "Check again" does. The load that failed may
   * have been a "Check again" whose re-read failed with it: with no
   * connection, `ZC.auth.refresh()` takes no copy and says so only in a
   * warning, and listCandidates fails on its own read of users/{uid}. Against
   * the emulators, with the age range widened from 18 to 100 in another tab
   * and "Check again" pressed offline, the Retry pressed once the connection
   * was back ranked with the 18 the page had loaded with, and said nobody
   * fits where a reload dealt three cards. It costs one more read of
   * users/{uid} a press (against the emulators a Retry read it three times,
   * where it had read it twice), and a Retry only ever follows a failure.
   *
   * One that never started has no profile for `load()` to rank against: it threw
   * a TypeError on every click and left the error where it was. Its guard
   * cannot simply be asked again either. requireProfile rejects when the
   * profile could not be read while the browser is online and no read is out
   * (auth.js), and asked a second time it rejects at once, reading nothing,
   * even once the store is reachable again. Loading the page afresh restores
   * the session, which reads the profile again; it also asks again for the
   * scripts a page that "did not all load" is missing.
   * @returns {void}
   */
  function retry() {
    if (state.me) load({ reread: true });
    else window.location.reload();
  }

  /**
   * Repaint the stack from state: skeletons, the error state, the empty state
   * or up to three cards. Cards that are mid-animation are left alone.
   * @returns {void}
   */
  function renderStack() {
    // Every swipe rebuilds the whole stack, which removes the element a
    // keyboard user was standing on. Remember that they were inside the deck so
    // the new top card can be handed the focus back; without this the swipe
    // drops focus on <body> and the next Tab restarts at the top of the page.
    const active = document.activeElement;
    const hadFocus = !!(active && active !== document.body && stackEl.contains(active));
    clearStack();
    if (state.error) renderError();
    else if (state.loading) renderSkeleton();
    else if (!state.queue.length) renderEmpty();
    else {
      state.queue.slice(0, STACK_SIZE).forEach(function (result, index) {
        placeInStack(buildCard(result, index));
      });
    }
    updateControls();
    if (state.detailsOpen) renderDetails();
    if (hadFocus) restoreDeckFocus();
    else settleFocus();
  }

  // Focus the deck dropped and could not yet put back, because there was
  // nowhere right to put it: see `restoreDeckFocus` and `updateControls`.
  let focusOwed = false;

  /**
   * Put focus back inside the freshly rebuilt stack: the live card when there
   * is one, otherwise the first control of whatever state replaced it.
   * @returns {void}
   */
  function restoreDeckFocus() {
    focusOwed = false;
    // Never pull focus out of something that owns it in its own right.
    if (state.burst) return;
    if (detailsEl && document.activeElement && detailsEl.contains(document.activeElement)) return;
    const target = topCard() || $('button, a[href]', stackEl);
    if (target && typeof target.focus === 'function') target.focus();
    // A skeleton has nothing in it that can take the focus. Retry and Check
    // again are removed by the very render that shows one, so the focus is
    // owed to the render that replaces it, when the deck has loaded.
    else focusOwed = true;
  }

  /**
   * Pay back focus the deck owes, unless somebody has put it somewhere since.
   * @returns {void}
   */
  function settleFocus() {
    if (!focusOwed) return;
    focusOwed = false;
    const active = document.activeElement;
    // Focus found on a disabled control has not moved since the control was
    // disabled under it, because a disabled control cannot be given the
    // focus. Chromium 158 leaves it there until after the next layout, and
    // only then drops it on <body>; see `updateControls`.
    if (!active || active === document.body || active.disabled) restoreDeckFocus();
  }

  /* ------------------------------------------------------------------------
     5. Controls, usage hint and the daily-limit banner
     ------------------------------------------------------------------------ */

  // Spends the counters in `state.budget` are not known to include yet, oldest
  // first: a hold for each, made by `reserve`. canSpend() answers from the
  // stored counter, and that counter only learns about a swipe once the write
  // resolves — so without this every swipe in a fast run is measured against
  // the same pre-run count, and the daily limit can be overrun by however many
  // writes are in flight.
  const reserved = { likes: [], superLikes: [] };

  // A hold is given back by the first read applied that includes its spend, in
  // the same step that applies that read, before anything paints. Kept a
  // moment longer, the spend is counted twice, once by the counter and once by
  // its own hold. It used to be given back only after the re-read had been
  // painted, and with two likes left that paint said none were: it disabled
  // the Like button under the keyboard that had just pressed it, so the deck
  // moved the focus onto the card, and the next Enter opened the explanation
  // instead of liking. A like pressed before that re-read had come back was
  // measured the same way, and refused with a like still left.
  //
  // A read includes every spend answered before it was asked for: the spend is
  // in the stored counter by then, or never will be, because an earlier
  // decision stood or the count failed. `settled` numbers the spends answered,
  // and a hold keeps its spend's number. A read asked for before that can
  // include the spend as well, and that was the read the deck checked a like
  // against: a like is counted in the write that stores it, and answered only
  // once the store has looked for a match after it, so a check made in between
  // found the like counted, its hold still held. Round 31 measured it against
  // the emulators, four likes left and pressed as fast as the card moved. With
  // the store timed, the third like's check, asked for at 148 ms, came back at
  // 213 ms with the first like counted, and the first like was answered at
  // 258 ms. With only the page watched, in 4 of 16 runs the third like left
  // the deck saying 0 of 25 likes were left, with the limit banner up and Like
  // disabled, for 27 to 73 ms, with one left; pressed in that time, as the
  // arrow key presses whatever the button says, the fourth was refused in 3 of
  // 16, the deck saying the day's likes were used up and to go Premium. So a
  // hold whose spend has gone out to the store (`sent`) also goes with the
  // first read whose count has reached the count that spend makes (`shows`):
  // one more than the count the spend's own check found, with the holds
  // before it on top. The deck writes one swipe at a time, so that is the
  // hold of the like being written, or of one answered while the read was
  // out. The count cannot say whose like moved it: another tab or device of
  // the account liking in that same moment moves it too, and until a read
  // counts both, the deck takes that like for the one it has out, which can
  // let one like more through. Two devices pressing the last like at the same
  // moment always could.
  //
  // That count takes every hold before it to be counted first, and one may
  // never be: its write failed, or found on record a decision made in another
  // tab or on another device, and wrote no count. Its place in the count then
  // stays empty, the count never reaches what the holds after it wait for,
  // and a check made once the next like was counted, before that like was
  // answered, counted it twice all the same. Round 31's review measured it on
  // the demo store with two likes left: the first like's write held, the
  // second like pressed, the first write then failed, or found a pass made in
  // another tab, and the second like was stored and counted, its answer held.
  // The third like was refused at 24 of 25, the deck saying the day's likes
  // were used up and to go Premium, and the day ended at 24. So a swipe that
  // leaves its place empty gives its hold back as its answer comes
  // (`releaseReservation`), and each hold made after it while it was held
  // then waits for a count one lower (`neverCounted`). A hold a count has
  // given back already lowers nothing: that count was taken for a like made
  // elsewhere, which stands in its place. Nor does one whose `shows` a count
  // reached while it waited its turn behind another like's write, for the
  // same reason (`countSeen`). Lowered all the same, with three likes left
  // and a pass made in another tab on the second card, three likes pressed
  // with the first write held and a like spent on another device, the first
  // like stored and counted at 24, the second finding the pass and the third
  // out and not yet counted, a fourth like was taken and the day ended at 26.
  // A found pass's hold used to wait for the read its answer asks for, and a
  // check asked before that answer and answered after it counted it as well:
  // with two likes left and the second like waiting its turn, the deck said
  // none were left, the banner up, as it said the first like was not
  // counted, and refused the third like with 23 stored; the day ended at 24.
  //
  // A failed write is taken to leave its place empty, since the deck takes it
  // to have stored nothing; one stored all the same can then let one like
  // more through, as another device's like can. So is a decision on record
  // that spends nothing from the hold's counter, as a pass or a super like
  // does for a like. A like on record for a like, or a super like for a
  // super like, may have been counted before the hold's check, and leave the
  // place empty, or after it, and stand in it: another tab or device liking
  // that person in the same moment, or this deck's own write, which the SDK
  // runs again when the answer to one that committed is lost. Taken to leave
  // it empty when another device liked that person once the deck's like was
  // out, it let a like through with 24 stored and the next like out, and the
  // day ended at 26. Kept as standing in it, it refused the last like with
  // one left: round 31's review measured it on the demo store with three
  // likes left and a like made in another tab on the card on top, 23 stored.
  // The deck's like on that card and the next like were pressed, every write
  // held, the first write found the like, the next was stored and counted,
  // its answer held, and the last like was refused at 24 of 25, the deck
  // saying the day's likes were used up and to go Premium; the day ended at
  // 24. This deck's own like found on record went the same way: a write the
  // store had and the deck was told had failed, 23 stored, its card liked
  // again and the like after it stored and counted at 24. So did a super
  // like found on record for a super like, on Premium: the last super like
  // was refused at 4 of 5. So such a hold is marked (`found`), and the first
  // read asked for after its answer that is applied decides. Its count has
  // reached the hold's `shows` only if a spend made elsewhere after the check,
  // the one on record or another, stands in the place; short of it, the
  // place is empty (`neverCounted`). A like another page stored from this
  // deck's note answers `replayed`, is taken as this deck's own, and was
  // counted after the check, so it stands in the place.
  //
  // That read must be applied before the next write goes out: one asked for
  // once the next like is counted holds that like as well, and takes it for
  // one standing in the place. persistSwipe waits for it, and reads again,
  // at most twice, while the hold is held, since a read that failed, or that
  // a newer read overtook, gives nothing back. Waiting for one read only,
  // the next write went out once it failed: round 31's review measured the
  // run above with the read after the first answer rejected once, the next
  // like stored and counted at 24 with its answer held, and the last like
  // refused at 24 of 25. With three reads in a row rejected, it still is. A
  // check asked for before a found like's answer decides nothing, since its
  // count may be older than the like on record: decided by that check as
  // well, the holds after it were lowered twice, and with two likes left a
  // fourth like was taken, 26. Kept, the hold is counted by that check: with
  // that like found and the read after its answer held, the third like was
  // refused with one left, and taken once that read was in.
  //
  // No check holds the day a hold's count is for: it is another day than a
  // read's when midnight passes between the hold's check and the read, or
  // when another device files the counters under another day. Nor does one
  // hold the highest count seen against the last, which differ when a read
  // asked for later is answered first, or after a demo reset.
  let settled = 0;

  // The highest count a real read has shown of each counter, by the day the
  // counters are filed under. Nothing the deck does takes a count back within
  // its day: a rewind counts a rewind, and gives no like back. A demo reset in
  // Settings does, rebuilding the demo account with none counted, and this
  // page keeps the higher count for the rest of that day, so a hold given back
  // then lowers nothing: with the deck loaded at 25 and the count put back to
  // 23 under it, a like whose write failed, pressed again once the next like
  // was counted at 24, was refused at 24 of 25. See `neverCounted`.
  const countSeen = { likes: {}, superLikes: {} };

  /**
   * What is left of a daily budget once the swipes still being written are
   * counted against it.
   * @param {'likes'|'superLikes'|'rewinds'} field usage counter
   * @returns {number} spends left, Infinity when unlimited or unknown
   */
  function remainingOf(field) {
    const budget = state.budget[field];
    if (!budget) return Infinity;
    const remaining = Number(budget.remaining);
    if (!isFinite(remaining)) return Infinity;
    return Math.max(0, remaining - (reserved[field] ? reserved[field].length : 0));
  }

  /**
   * Hold a spend against its budget until a read that includes it is applied;
   * see `settled`.
   * @param {'likes'|'superLikes'} field usage counter
   * @param {{remaining:number, limit:number, day?:string}} budget the answer
   *   the spend was checked against, the holds it includes given back
   * @returns {{shows:number, day:(string|null), sent:boolean, settled:number, found:boolean}} the hold
   */
  function reserve(field, budget) {
    const counted = Number(budget.limit) - Number(budget.remaining);
    const hold = {
      // No count shows a spend on an unlimited plan, or one checked against
      // an estimate; the read asked for after it is answered gives it back.
      shows: isFinite(counted) ? counted + reserved[field].length + 1 : Infinity,
      day: typeof budget.day === 'string' ? budget.day : null,
      sent: false,
      settled: 0,
      // Its write found on record a spend from its own counter, which may
      // stand in its place or not; see `settled`.
      found: false
    };
    reserved[field].push(hold);
    return hold;
  }

  /**
   * Give a hold back straight away, for a swipe that spent nothing: its write
   * failed, its card had gone, or it found on record a decision that spends
   * nothing from its counter. No read will ever include it, so there is
   * nothing to wait for, and the holds after it wait for a count one lower
   * (`neverCounted`). A spend that went through is given back by the read
   * that includes it instead; see `settled`. A hold a read's count gave back
   * before then is already gone.
   * @param {string|null} field usage counter, or null for a free action
   * @param {Object|null} hold the swipe's hold, from `reserve`
   * @returns {void}
   */
  function releaseReservation(field, hold) {
    const holds = field ? reserved[field] : null;
    if (!holds) return;
    neverCounted(field, hold);
    const at = holds.indexOf(hold);
    if (at !== -1) holds.splice(at, 1);
    paintBudgets();
  }

  /**
   * Lower by one the count each hold made after `hold` waits for, its swipe
   * having written no count: those counts took its spend to come first; see
   * `settled`. Only while `hold` is held. One a read's count has given back
   * already was taken for a spend made elsewhere, which stands in its place,
   * and so was a count on its day that has reached its `shows` (`countSeen`).
   * For a like or a super like found on record for its own counter, called
   * by the first read asked for after its answer that is applied
   * (`giveBackIncluded`), whose count is then the one that says.
   * @param {string|null} field usage counter, or null for a free action
   * @param {Object|null} hold the swipe's hold, from `reserve`
   * @returns {void}
   */
  function neverCounted(field, hold) {
    const holds = field ? reserved[field] : null;
    const at = holds ? holds.indexOf(hold) : -1;
    if (at === -1) return;
    if (hold.day !== null && countSeen[field][hold.day] >= hold.shows) return;
    for (let later = at + 1; later < holds.length; later += 1) holds[later].shows -= 1;
  }

  /**
   * Mark a hold as standing for a spend the store can already see, or never
   * will; see `settled`. The next read asked for that is applied with a real
   * answer gives it back, if no read's count has.
   * @param {Object|null} hold the swipe's hold, or null for a free action
   * @returns {void}
   */
  function settleReservation(hold) {
    if (hold) hold.settled = (settled += 1);
  }

  /**
   * How many spends a read asked for now comes after: those answered so far.
   * Taken as the question is asked. One answered while the read is in flight
   * may have landed after the read did, and the read's count says whether it
   * did; see `giveBackIncluded`.
   * @returns {number}
   */
  function settledSoFar() {
    return settled;
  }

  /**
   * Give back the holds a read includes, once its answer for `field` is in
   * `state.budget` and before anything paints: those whose spend was answered
   * before the read was asked for, and those whose spend has gone out and
   * whose count the read's count has reached; see `settled`. Only for a real
   * answer: an estimate stands in for a read that never came back, and
   * includes nothing. The read's count is kept (`countSeen`), and decides the
   * place of a like found on record whose answer the read was asked after.
   * @param {string} field usage counter the read answered
   * @param {number} included `settledSoFar()` from when the read was asked for
   * @param {{remaining:number, limit:number}} budget the read's answer for `field`
   * @param {string} [day] the day the read's counters are filed under
   * @returns {void}
   */
  function giveBackIncluded(field, included, budget, day) {
    const holds = reserved[field];
    if (!holds) return;
    // An answer with none left gives the limit as the count, though the
    // count may be past it. That still reaches every finite `shows`, which is
    // never past the limit, because a hold is only made with a spend left.
    const counted = Number(budget.limit) - Number(budget.remaining);
    const seen = countSeen[field];
    if (isFinite(counted) && typeof day === 'string' && !(seen[day] >= counted)) seen[day] = counted;
    for (let at = holds.length - 1; at >= 0; at -= 1) {
      const hold = holds[at];
      const answered = hold.settled > 0 && hold.settled <= included;
      const shown = hold.sent && hold.day !== null && hold.day === day && counted >= hold.shows;
      // A like found on record goes with the first read asked for after its
      // answer that is applied, and that read's count says whether a like
      // made elsewhere stands in its place (`neverCounted`). The holds after
      // it have not gone out yet: persistSwipe reads again, at most twice,
      // while the hold is held, before the next write goes out. With those
      // three reads failing, the next write may have gone out by the time
      // one is, and its like be in this count; see `settled`.
      if (answered && hold.found && hold.day !== null && hold.day === day && isFinite(hold.shows)) {
        neverCounted(field, hold);
      }
      if (answered || shown) holds.splice(at, 1);
    }
  }

  /** True when the field has a known, exhausted budget. */
  function exhausted(field) {
    const budget = state.budget[field];
    if (!budget) return false;
    return budget.allowed === false || remainingOf(field) <= 0;
  }

  /** Enable exactly the buttons that can do something right now. */
  function updateControls() {
    // Read before anything is disabled, because Chromium takes the focus off a
    // button that is disabled under it, and not always at the same point. On
    // this page Chromium 141 (in Playwright 1.56) has it on <body> within the
    // task that disabled the button, and from then on nothing says where it
    // was. Chromium 158 (in Playwright 1.63) leaves it on the disabled button
    // for the rest of that task, and moves it onto <body> only after the next
    // layout: the next frame's, which comes after that frame's animation frame
    // callbacks, unless a script forces a layout sooner. settleFocus pays it
    // back from either.
    const focused = document.activeElement;
    const live = !state.loading && !state.error && state.queue.length > 0;
    if (buttons.pass) buttons.pass.disabled = !live;
    if (buttons.info) buttons.info.disabled = !live;
    if (buttons.like) buttons.like.disabled = !live || exhausted('likes');
    if (buttons.super) buttons.super.disabled = !live || exhausted('superLikes');
    if (buttons.rewind) buttons.rewind.disabled = !state.history.length;
    // The day's last like from Like, the free super like from Super, a rewind
    // that empties the history from Rewind, a pass on the last card from Pass:
    // each disables the very button that was pressed, under the keyboard that
    // pressed it. Mid-commit the card on top is still the one leaving, so while
    // a swipe or a rewind is in flight the render that rebuilds the stack pays
    // the focus back, onto the card it puts on top; otherwise it is paid here.
    const onButton = Object.keys(buttons).some(function (name) { return buttons[name] === focused; });
    if (onButton && focused.disabled) focusOwed = true;
    if (!state.busy) settleFocus();
  }

  /** Render "n of m likes left today" under the deck. */
  function updateUsageHint() {
    if (!usageEl) return;
    const likes = state.budget.likes;
    const supers = state.budget.superLikes;
    if (!likes || likes.estimated) {
      usageEl.textContent = 'Drag a card, tap a button, or use the arrow keys.';
      return;
    }
    // Counts come through remainingOf(), so the hint drops the moment a swipe
    // is committed rather than when its write happens to land.
    const parts = [];
    parts.push(likes.limit === Infinity
      ? 'Unlimited likes'
      : remainingOf('likes') + ' of ' + likes.limit + ' likes left today');
    // The super likes are left out while their budget is a guess
    // (`estimatedBudget`, standing in for a read that failed, its limit
    // Infinity), and drawn again once a read answers for them. Drawn, the
    // guess told a free account it had unlimited super likes: in demo mode, at
    // 390x844 and at 1280x800, the hint said "25 of 25 likes left today ·
    // unlimited super likes · Free plan" after a super like whose own read
    // failed, and "24 of 25 likes left today · unlimited super likes · Free
    // plan" after a like whose own read was answered while the deck's full
    // reads failed.
    if (supers && !supers.estimated) {
      const left = remainingOf('superLikes');
      parts.push(supers.limit === Infinity
        ? 'unlimited super likes'
        : left + ' super ' + (left === 1 ? 'like' : 'likes') + ' left');
    }
    parts.push(likes.plan === 'premium' ? 'Premium' : 'Free plan');
    usageEl.textContent = parts.join(' · ');
  }

  /**
   * Milliseconds until the next local midnight, or, given the day the
   * counters are filed under and that day is later than this device's own,
   * until the local midnight that ends it. That is when they reset: a record
   * up to a day ahead is spent against until this device's own day passes
   * its date (data-store.js USAGE_DAYS_AHEAD). Counted to the next midnight
   * instead, a deck put back to 22:31 with the next day's likes spent said
   * they came back in 1h 28m, and three minutes past that midnight, with
   * still none, said 23h 56m.
   * @param {string} [day] the YYYY-MM-DD day the counters are filed under
   * @returns {number}
   */
  function msToMidnight(day) {
    const now = new Date();
    const later = typeof day === 'string' && day > ZC.util.todayKey(now) ? ZC.util.toDate(day) : null;
    const from = later || now;
    const midnight = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, 0, 0, 0, 0);
    return Math.max(0, midnight.getTime() - now.getTime());
  }

  /** Day names for `backAt`, in the order Date#getDay numbers them. */
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /**
   * Which midnight counters filed under `day` come back at, as the deck's
   * sentences say it. On this device's own day it is the next one. On the
   * day after it, a record this device spends against until its own day
   * passes that date (data-store.js USAGE_DAYS_AHEAD), it is the one after,
   * and "at midnight" alone gave the nearer one to anyone who hears the
   * deck rather than reads its countdown: over a banner counting 25h 59m,
   * its region said "They come back at midnight.", and a refused like's
   * toast "They reset at midnight".
   *
   * That later day is named, not called tomorrow, because a sentence said
   * before this device's midnight can still be there after it: the deck's
   * region keeps what its last refusal said until it has something else to
   * say. Called tomorrow, it went on saying so on that day, which made it a
   * day late, and so did the banner's region, which was then said only as
   * the banner went up: round 31's review left decks a day behind open from
   * 22:00 to 00:00:31, every timer run, and under a banner counting 23h 59m,
   * with 1,439 minutes left of the day the likes were spent on, the banner's
   * region said "They come back at midnight at the end of tomorrow." and,
   * where Like had been refused at 22:00, the deck's own region "It resets
   * at midnight at the end of tomorrow.". A name stays true on the day it
   * names. (The banner's region is now said again whenever its sentence
   * changes; see `updateLimitBanner`.)
   * @param {string} [day] the YYYY-MM-DD day the counters are filed under
   * @returns {string} 'at midnight', or 'at midnight at the end of Sunday'
   */
  function backAt(day) {
    const later = typeof day === 'string' && day > ZC.util.todayKey() ? ZC.util.toDate(day) : null;
    return later ? 'at midnight at the end of ' + WEEKDAYS[later.getDay()] : 'at midnight';
  }

  /** '6h 21m' / '21m 07s' / '38s' — precise where precision is interesting. */
  function formatCountdown(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    if (hours > 0) return hours + 'h ' + pad(minutes) + 'm';
    if (minutes > 0) return minutes + 'm ' + pad(seconds) + 's';
    return seconds + 's';
  }

  /** The banner's first sentence: the half of it that does not tick. */
  function likesUsedSentence(budget) {
    const limit = budget.limit === Infinity ? 'your' : 'all ' + budget.limit;
    return 'You have used ' + limit + ' likes for today.';
  }

  /** One tick of the countdown inside the limit banner. */
  function tickCountdown() {
    const budget = state.budget.likes;
    if (!bannerTextEl || !budget) return;

    // Midnight is detected by the date CHANGING, not by a countdown reaching
    // zero: `msToMidnight` rebuilds its target from `new Date()` on every tick,
    // so it is always a midnight still to come and can never reach zero — 1ms
    // at 23:59:59.999, then 86,400,000 one second later. `if (remaining <= 0)` was
    // therefore dead code, and with it the only thing that re-read the daily
    // budget while the limit banner was up: someone who hit their limit and
    // left the tab open watched the countdown run down, wrap around, and keep
    // telling them to wait. `watchDay` re-reads at midnight whether or not the
    // banner is up. The check stays here as well because this tick and that
    // timer both come round within a second of midnight, in no fixed order, and
    // a tick that came first would start counting down to the next midnight
    // under a banner the new day has already lifted.
    if (budgetDay && budgetDay !== ZC.util.todayKey()) {
      refreshBudgets();
      return;
    }

    const remaining = msToMidnight(countedDay);
    bannerTextEl.textContent = likesUsedSentence(budget) + ' They come back in ' +
      formatCountdown(remaining) + ', at midnight.';
  }

  /**
   * Show or hide the daily-limit banner, run its countdown while shown, and
   * announce it as it goes up, and again only if what the announcement says
   * has changed under it.
   * @returns {void}
   */
  function updateLimitBanner() {
    if (!bannerEl) return;
    const out = exhausted('likes');
    // Read before the toggle: hidden to shown is the one moment there is news.
    const raised = out && bannerEl.classList.contains('hidden');
    bannerEl.classList.toggle('hidden', !out);
    if (out) {
      tickCountdown();
      // Said by its own region, once, and never by the countdown. The banner
      // used to be the live region itself, so every tick was a change inside
      // it: one a second for as long as the banner was up, and in the last
      // hour before midnight a different sentence each time. The countdown is
      // still on screen and can still be read; it is no longer read out.
      //
      // Said again when what it says has changed under a banner that stays
      // up, as a read under it can find the counters filed under the day
      // after this device's own (see `countedDay`): once another device of
      // the account has spent that day, or once this device's clock has been
      // put back across midnight, which leaves the counters' day where it
      // was and takes the device's own back to the day before. Said only as
      // it went up, the region kept "They come back at midnight." over a
      // countdown of 25h 59m after a press found the next day spent
      // elsewhere, and over 25h 29m after the clock went back two hours
      // under a deck with its own day spent (round 31's review, probe q3, S2
      // and S3). A like refused on the day the banner went up for leaves the
      // sentence as it was, and the region alone (12-accessibility). The
      // sentence also changes at this device's midnight on a deck a day
      // behind, from naming the later day to "at midnight", both true, and
      // is said once more then.
      if (bannerStatusEl) {
        const sentence = likesUsedSentence(state.budget.likes) + ' They come back ' + backAt(countedDay) + '.';
        if (raised || bannerStatusEl.textContent !== sentence) bannerStatusEl.textContent = sentence;
      }
      if (!state.countdown) state.countdown = window.setInterval(tickCountdown, 1000);
      return;
    }
    if (state.countdown) {
      window.clearInterval(state.countdown);
      state.countdown = null;
    }
    // Emptied with the banner. The region is always rendered, so a sentence
    // left in it would go on telling a screen reader the likes are used up
    // after they have come back.
    if (bannerStatusEl) bannerStatusEl.textContent = '';
  }

  /**
   * The answer to fall back on when the store could not give one. Failing open
   * is deliberate: a transient storage error must not lock somebody out of
   * their own deck. `estimated` marks it a guess, so the hint under the deck
   * does not claim a budget nobody has actually confirmed.
   * @returns {{allowed:boolean, remaining:number, limit:number, plan:string, estimated:boolean}}
   */
  function estimatedBudget() {
    return { allowed: true, remaining: Infinity, limit: Infinity, plan: state.me.plan || 'free', estimated: true };
  }

  /** Whether a store answer is shaped like a budget rather than like nothing. */
  function isBudget(answer) {
    return !!answer && typeof answer.allowed === 'boolean';
  }

  /**
   * Ask the store whether one action is still affordable today. Used where a
   * single field is at stake — the check before a spend, and rewind's. The
   * same read says which day the answer is for; see `countedDay`.
   * @param {'likes'|'superLikes'|'rewinds'} field usage counter
   * @returns {Promise<{allowed:boolean, remaining:number, limit:number, plan:string, day?:string}>}
   */
  async function checkBudget(field) {
    try {
      const answer = await ZC.store.canSpend(state.me.uid, field, { day: true });
      if (isBudget(answer)) return answer;
    } catch (err) {
      console.warn('[zc] Could not read the daily limit for ' + field + ':', err);
    }
    return estimatedBudget();
  }

  /** Repaint everything that reads the daily budgets. */
  function paintBudgets() {
    updateUsageHint();
    updateLimitBanner();
    updateControls();
  }

  // Bumped by every refresh so a slow earlier read cannot land on top of a
  // newer one and hand back budget that has already been spent.
  let budgetRead = 0;

  /**
   * Re-read every counter and repaint the hint, the banner and the buttons.
   * @param {{learning?:boolean}} [options] also ask the same read for the
   *   stored affinity table (persistSwipe)
   * @returns {Promise<Object|null>} the stored table when asked for and read,
   *   else null
   */
  async function refreshBudgets(options) {
    const token = budgetRead + 1;
    budgetRead = token;
    // Taken when the question is asked, not when the answer comes back, so it
    // can only ever be older than the counters it describes. A read that
    // straddles midnight is then asked again by `watchDay`, rather than being
    // filed under a day it may not belong to.
    budgetDay = ZC.util.todayKey();
    const included = settledSoFar();
    const fields = ['likes', 'superLikes', 'rewinds'];
    // One call, not three. `canSpendAll` answers every field from a single read
    // of `users/{uid}`; three `checkBudget` calls in a Promise.all read the same
    // document six times, which on a Spark project's 50,000 reads a day was the
    // most expensive thing the deck did — and it ran after every swipe. The
    // same read says which day its answers are for, for the banner's countdown.
    let all = null;
    try {
      all = await ZC.store.canSpendAll(state.me.uid, { learning: !!(options && options.learning), day: true });
    } catch (err) {
      console.warn('[zc] Could not read the daily limits:', err);
    }
    const learning = all && all.learning && typeof all.learning === 'object' ? all.learning : null;
    // A read overtaken by a newer one gives nothing back: the newer one was
    // asked for later, so it includes everything this one would have, and
    // gives it back if it is applied with a real answer. Its table is still
    // as new as the read.
    if (token !== budgetRead) return learning;
    fields.forEach(function (field) {
      const answer = all && all[field];
      state.budget[field] = isBudget(answer) ? answer : estimatedBudget();
      if (isBudget(answer)) giveBackIncluded(field, included, answer, all.day);
    });
    countedDay = all && typeof all.day === 'string' ? all.day : null;
    paintBudgets();
    watchDay();
    return learning;
  }

  /**
   * Take up the plan of each newer copy of the account handed to this page,
   * and everything a load ranks with but the learning. The copies are the
   * re-reads another tab's plan switch, theme or notifications save, or demo
   * reset has it make (app.js `accountChanged`), and the ones "Check again"
   * and Retry make (see `load` and `retry`). The deck kept the plan it loaded
   * with: its hint, its limit banner and its buttons went on with the old
   * plan's budgets, so a free account out of likes that switched to Premium in
   * another tab came back to a deck still refusing them, and the next load
   * would have ranked on the old plan's weights. It kept the rest of the copy
   * it loaded with as well, and every load ranks with that copy: the
   * preferences, the profile, whose age, gender and place the engine's filters
   * read because they are mutual, and the block list. A demo reset in another
   * tab empties the list: with one person on it, "Check again" then ranked 14
   * and left her out, where a reload ranked 15 with her on top. The deck edits
   * none of those three, so they are taken whole. The learning is this page's,
   * ahead of any copy while a save of it is out.
   * The budgets are read again, as after a swipe: one read of users/{uid},
   * and only when the plan has changed. The cards on screen keep their order.
   * @param {Object|null} doc UserDoc, or null once signed out
   * @returns {void}
   */
  function onAccountDoc(doc) {
    if (!doc || !state.me || doc.uid !== state.me.uid) return;
    if (doc.preferences) state.me.preferences = doc.preferences;
    if (doc.profile) state.me.profile = doc.profile;
    if (Array.isArray(doc.blocked)) state.me.blocked = doc.blocked;
    if (doc.plan === state.me.plan) return;
    state.me.plan = doc.plan;
    refreshBudgets();
  }

  /**
   * Re-read the budgets once the day they were read for is over, and until
   * then wait for the next local midnight to ask again.
   *
   * The counters reset at midnight, and the hint, the Super button and the
   * banner are painted from a read. Every swipe that saves repeats that read,
   * and so does a rewind that goes through, but nothing repeated it because
   * the day had turned except the banner's countdown, which runs only while
   * the likes are used up. So on the ordinary evening, with the free super
   * like spent and likes left, a deck nobody touched went on showing
   * yesterday's numbers and a disabled Super button into the new day, until
   * the next swipe read them again.
   *
   * A timer is not enough on its own: one that was due while the machine slept
   * is not something to count on afterwards. So coming back to the tab asks
   * too (see `wireControls`). Neither costs a read unless the day has actually
   * changed.
   * @returns {void}
   */
  function watchDay() {
    window.clearTimeout(dayTimer);
    dayTimer = null;
    if (!budgetDay) return;
    // `refreshBudgets` comes back here once it has painted.
    if (budgetDay !== ZC.util.todayKey()) {
      refreshBudgets();
      return;
    }
    // A timer that wakes a moment early finds the same day and simply sets
    // itself again for what is left.
    dayTimer = window.setTimeout(watchDay, msToMidnight());
  }

  /* ------------------------------------------------------------------------
     6. Dragging the top card
     ------------------------------------------------------------------------ */

  /** Which action a drag currently reads as, or null for "not yet". */
  function intentOf(dx, dy) {
    if (dy < -STAMP_PX && Math.abs(dy) > Math.abs(dx)) return 'super';
    if (dx > STAMP_PX) return 'like';
    if (dx < -STAMP_PX) return 'pass';
    return null;
  }

  /** Reveal the stamp for an action (or hide all of them for null). */
  function showStamp(card, action) {
    const wanted = action ? STAMP_CLASS[action] : null;
    $$('.swipe-stamp', card).forEach(function (stamp) {
      stamp.classList.toggle('is-visible', !!wanted && stamp.classList.contains(wanted));
    });
  }

  /** Follow the pointer: translate, tilt, and stamp once past the threshold. */
  function paintDrag(card, dx, dy) {
    const rotation = ZC.util.clamp(dx * ROTATION_PER_PX, -MAX_ROTATION_DEG, MAX_ROTATION_DEG);
    const tilt = reduceMotion() ? 0 : rotation;
    card.style.setProperty('transform',
      'translate3d(' + Math.round(dx) + 'px, ' + Math.round(dy) + 'px, 0) rotate(' + tilt.toFixed(2) + 'deg)');
    showStamp(card, intentOf(dx, dy));
  }

  /** Drop the drag transform so the CSS transition springs the card back. */
  function resetCard(card) {
    if (!card) return;
    card.style.removeProperty('transform');
    showStamp(card, null);
  }

  /**
   * Decide what a finished drag meant: distance past the commit threshold, or
   * a fast enough flick in a direction it had already started to travel.
   * @param {number} dx horizontal travel
   * @param {number} dy vertical travel
   * @param {number} vx horizontal velocity in px/ms
   * @param {number} vy vertical velocity in px/ms
   * @returns {'like'|'pass'|'super'|null}
   */
  function decideDrag(dx, dy, vx, vy) {
    const upward = Math.abs(dy) > Math.abs(dx);
    if (upward && (dy < -COMMIT_PX || (vy < -COMMIT_VELOCITY && dy < -STAMP_PX))) return 'super';
    if (dx > COMMIT_PX || (vx > COMMIT_VELOCITY && dx > STAMP_PX)) return 'like';
    if (dx < -COMMIT_PX || (vx < -COMMIT_VELOCITY && dx < -STAMP_PX)) return 'pass';
    return null;
  }

  /**
   * Wire Pointer Events onto a card. One pointer at a time, captured so the
   * gesture survives leaving the element.
   * @param {HTMLElement} card the live .swipe-card
   * @returns {void}
   */
  function attachDrag(card) {
    let activeId = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let dx = 0;
    let dy = 0;
    let dragging = false;

    card.addEventListener('pointerdown', function (event) {
      if (activeId !== null || state.busy || state.burst) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      activeId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      startTime = event.timeStamp || Date.now();
      dx = 0;
      dy = 0;
      dragging = false;
      try {
        card.setPointerCapture(activeId);
      } catch (err) {
        // Capture is an optimisation; the move handler still works without it.
      }
    });

    card.addEventListener('pointermove', function (event) {
      if (event.pointerId !== activeId) return;
      dx = event.clientX - startX;
      dy = event.clientY - startY;
      if (!dragging) {
        if (Math.abs(dx) < DRAG_SLOP_PX && Math.abs(dy) < DRAG_SLOP_PX) return;
        dragging = true;
        card.classList.add('is-dragging');
      }
      paintDrag(card, dx, dy);
    });

    /** Finish the gesture: commit it, or let the card spring home. */
    function finish(event, cancelled) {
      if (event.pointerId !== activeId) return;
      try {
        if (card.hasPointerCapture && card.hasPointerCapture(activeId)) card.releasePointerCapture(activeId);
      } catch (err) {
        // Already released — nothing to do.
      }
      const elapsed = Math.max(1, (event.timeStamp || Date.now()) - startTime);
      const wasDragging = dragging;
      const travelX = dx;
      const travelY = dy;
      activeId = null;
      dragging = false;
      card.classList.remove('is-dragging');

      if (!wasDragging || cancelled) {
        resetCard(card);
        return;
      }
      const action = decideDrag(travelX, travelY, travelX / elapsed, travelY / elapsed);
      // A deck that cannot commit just now refuses without a word: the match
      // overlay goes up when a like's write answers, which can be in the middle
      // of the next card's drag, and commit() returned early and left that card
      // where the drag had put it, tilted and stamped, with nothing stored. So
      // it goes home instead, the same as a drag too short to count.
      if (!action || state.busy || state.burst) {
        resetCard(card);
        return;
      }
      commit(action);
    }

    card.addEventListener('pointerup', function (event) { finish(event, false); });
    card.addEventListener('pointercancel', function (event) { finish(event, true); });
  }

  /* ------------------------------------------------------------------------
     7. Committing a swipe
     ------------------------------------------------------------------------ */

  /**
   * Send the card away. It is moved to the end of the stack and pinned on top
   * with inline styles so the depth rules for the cards behind it stay right.
   * @param {HTMLElement} card the card leaving
   * @param {'like'|'pass'|'super'} action which way it goes
   * @returns {void}
   */
  function animateOut(card, action) {
    showStamp(card, action);
    card.setAttribute('data-exiting', '1');
    card.setAttribute('aria-hidden', 'true');
    card.setAttribute('tabindex', '-1');
    card.style.setProperty('pointer-events', 'none');
    stackEl.appendChild(card);
    card.style.setProperty('display', 'block');
    card.style.setProperty('z-index', '6');
    card.classList.add(EXIT_CLASS[action] || 'is-gone-right');

    let removed = false;
    function remove() {
      if (removed) return;
      removed = true;
      card.removeEventListener('transitionend', onEnd);
      if (card.parentNode) card.parentNode.removeChild(card);
    }
    function onEnd(event) {
      if (event.target === card) remove();
    }

    // Reduced motion: the card simply disappears, no flight.
    if (reduceMotion()) {
      window.setTimeout(remove, 20);
      return;
    }
    card.addEventListener('transitionend', onEnd);
    window.setTimeout(remove, EXIT_MS);
  }

  /**
   * The one path every swipe takes, whatever triggered it.
   * @param {'like'|'pass'|'super'} action what the user chose
   * @returns {Promise<void>}
   */
  async function commit(action) {
    if (state.busy || state.burst) return;
    const result = state.queue[0];
    if (!result || state.loading || state.error) return;
    state.busy = true;

    let card = topCard();
    const field = SPEND_FIELD[action];
    let hold = null;

    // Daily limits are checked before anything is spent or animated — against
    // the stored counter *and* the swipes still being written, which the store
    // cannot see yet.
    if (field) {
      const included = settledSoFar();
      const budget = await checkBudget(field);
      state.budget[field] = budget;
      // A likes budget comes with the day it is for, and the banner it raises
      // here, refused or on the day's last like, counts down to that day's
      // end. With the day kept from the deck's last full read, a deck loaded
      // on its own day with likes left, whose next day another device of the
      // account then spent, said after a refused like that they came back in
      // 1h 59m, with 1,560 minutes left of that day; and after the next day's
      // last like, the same until its write landed and the budgets were read
      // again.
      if (field === 'likes') countedDay = typeof budget.day === 'string' ? budget.day : null;
      if (!budget.estimated) giveBackIncluded(field, included, budget, budget.day);
      if (!budget.allowed || remainingOf(field) <= 0) {
        state.busy = false;
        resetCard(card);
        paintBudgets();
        refuse(field, budget);
        return;
      }
      // Held until a read that includes the spend is applied; see `settled`.
      hold = reserve(field, budget);
      // And repainted, or the reservation is invisible. `remainingOf` subtracts
      // the holds in `reserved` precisely so the hint can drop the moment a
      // swipe is committed — which `updateUsageHint`'s own comment claims it
      // does — but nothing on this path repainted it, so the number sat at its
      // old value until the write landed and `refreshBudgets` came back. The
      // whole point of reserving is to not wait for that.
      paintBudgets();
    }

    // The budget read is the one wait on this path, and the deck can change
    // under it: an earlier swipe whose write failed puts its card back on top
    // while this one waits. So the card is found again by who is on it rather
    // than taken from the top. Taking the top removed the card just put back,
    // under this swipe's name, and left the one this swipe was for on top.
    // Gone from the deck altogether is not something any path produces today
    // (only `load` replaces the queue, and nothing that starts one is on screen
    // while a card is), but `splice(-1, 1)` would quietly drop the last card,
    // so that ends the swipe instead.
    const at = state.queue.indexOf(result);
    if (at === -1) {
      state.busy = false;
      releaseReservation(field, hold);
      return;
    }
    card = $$('.swipe-card:not([data-exiting])', stackEl).filter(function (node) {
      return node.dataset.uid === result.uid;
    })[0] || null;

    const entry = {
      result: result,
      action: action,
      field: field,
      hold: hold,
      matched: false,
      matchId: null,
      pending: true
    };
    // Noted before the card leaves, so that another page stores the swipe, and
    // counts it, should this one go first; see `persistSwipe`.
    ZC.store.noteSwipe(state.me.uid, result.uid, action, { count: field });
    // animateOut() moves the card inside the stack, and moving a node blurs it,
    // so whether the keyboard was on the deck has to be read before that.
    const keyboardOnDeck = !!(card && document.activeElement && card.contains(document.activeElement));

    state.queue.splice(at, 1);
    state.history.push(entry);
    if (card) animateOut(card, action);
    renderStack();
    if (keyboardOnDeck) restoreDeckFocus();
    state.busy = false;

    const next = state.queue[0];
    announce(ACTION_VERB[action] + ' ' + nameOf(result.profile) + '. ' + (next
      ? 'Next: ' + nameOf(next.profile) + ', ' + Math.round(next.score) + '% match.'
      : 'That was the last profile in your deck.'));

    // Storage, usage and learning happen behind the animation. The deck is
    // already usable again by the time any of this resolves.
    queueSwipeBookkeeping(entry);
  }

  /**
   * Explain a refused action without ever blaming the user's browser, and
   * say which midnight the budget comes back at: the answer that refused it
   * says which day it is for (see `backAt`).
   * @param {'likes'|'superLikes'} field the counter that is used up
   * @param {{plan:string, day?:string}} budget the answer that refused it
   * @returns {void}
   */
  function refuse(field, budget) {
    const when = backAt(budget.day);
    if (field === 'superLikes') {
      toast(budget.plan === 'premium'
        ? 'That is all your super likes for today. They reset ' + when + '.'
        : 'Free accounts get one super like a day. Yours resets ' + when + '.', 'warn');
      announce('Super like unavailable: your daily limit is used up.');
      return;
    }
    toast('You have used today\'s likes. They reset ' + when + ' — or go Premium for unlimited.', 'warn');
    announce('Like unavailable: your daily limit is used up. It resets ' + when + '.');
  }

  /**
   * Write the swipe, spend the budget, fold the swipe into the learning model
   * and celebrate a match. Never blocks the deck; a failure puts the card back.
   * @param {Object} entry the history entry created by commit()
   * @returns {Promise<void>}
   */
  // One swipe's bookkeeping at a time. persistSwipe is deliberately not
  // awaited — the deck must never wait on a counter — but that means swipe N's
  // writes can still be in flight when swipe N+1 opens its usage transaction,
  // and the two would be back to moving the document version under each other.
  // Sequencing the calls costs the deck nothing (it never waited anyway) and
  // makes the ordering the same one the user performed, so a learning map can
  // never be overwritten by the older one that a previous swipe computed.
  //
  // Four rapid keyboard likes, 60ms apart, produced zero rejected commits both
  // before and after this chain, so it is a guard against a window rather than
  // a fix for a measured failure — the measured one was inside a single swipe
  // and is fixed above. Said plainly because the difference matters.
  //
  // Nothing holds the page while swipes wait their turn here, and the deck has
  // said "Liked <name>" for each. Leaving cut the chain wherever it was. Round
  // 31 measured five likes at 20 of 25 against the emulators, the nav's
  // Matches link followed straight after the fifth: one stored, and the next
  // load dealt three of the four it lost back on top. Followed 250 ms after,
  // three were stored and one of those never counted, and the next load
  // offered one more like than the plan allows. So each swipe is noted as its
  // card leaves (commit), stored with its count in one write (`persistSwipe`),
  // and what a page leaves unstored the next page stores (data-store.js
  // `finishOwedSwipes`). A prompt before leaving would not have held: iOS
  // Safari never shows one, and nothing asks when the tab is closed or the
  // system ends it.
  let bookkeeping = Promise.resolve();

  // Cards this deck put back after a write it was told had failed, by uid,
  // with the action that write carried; see `persistSwipe`.
  const putBack = {};

  /**
   * Run one swipe's bookkeeping after any still running.
   * @param {Object} entry the queue entry being persisted
   * @returns {void}
   */
  function queueSwipeBookkeeping(entry) {
    bookkeeping = bookkeeping
      .catch(function () {})
      .then(function () { return persistSwipe(entry); });
  }

  async function persistSwipe(entry) {
    let outcome = null;
    let unchecked = null;
    // A pass reads the account before it is written. A like or a super like
    // has read it already, in commit()'s budget check, and the store asks
    // Firebase whether an account whose document that read found missing
    // still exists before it writes the swipe (recordSwipe in data-store.js):
    // another device may have deleted it while this deck stayed open. A pass
    // had no read before its write, only the one after it, and measured
    // against the emulators, a pass made on a deck left open after such a
    // deletion was stored. So that read, of the budgets and the stored table
    // the learning is built on, comes first for a pass: still one read.
    const ahead = entry.field ? null : await refreshBudgets({ learning: true });
    try {
      // With its count, in the same write: a swipe this stores is counted,
      // and one it finds on record is not counted again (data-store.js
      // recordSwipe). The deck used to store the swipe and bump the counter
      // after it, three round trips later, and a page left in between kept
      // the swipe and lost its count: a like at 24 of 25, the deck left 100
      // to 124 ms after it, was stored and never counted, and the deck loaded
      // again offered one more.
      //
      // From here a read's count may hold it, before it is answered; see
      // `settled`.
      if (entry.hold) entry.hold.sent = true;
      outcome = await ZC.store.recordSwipe(state.me.uid, entry.result.uid, entry.action, { count: entry.field });
    } catch (err) {
      console.warn('[zc] The swipe could not be saved:', err);

      // `recordSwipe` writes the swipe and then goes looking for a match, so a
      // failure can land on either side of the one write that matters. It says
      // which: `swipeStored` marks a rejection that arrived after the decision
      // was already in storage. This used to assume every failure meant the
      // swipe was lost — "only this write failing means the swipe is not
      // stored", which was true of the first line of recordSwipe and of nothing
      // after it.
      //
      // Taking the card back when the swipe did land is worse than it looks. A
      // recorded decision stands: a second swipe on that card is not stored,
      // only answered with the decision on record, so the deck would be
      // offering a choice the account no longer has — most sharply when
      // somebody swipes the other way the second time.
      if (!(err && err.swipeStored)) {
        entry.pending = false;
        releaseReservation(entry.field, entry.hold);
        putBack[entry.result.uid] = entry.action;
        restoreEntry(entry);
        toast('That swipe did not save. The card is back on top — try again.', 'error');
        return;
      }

      // Stored, but we never found out whether it was mutual: said below, once
      // it is known whether the decision stored is this one. The rejection
      // names a decision already on record the way an answer does.
      unchecked = err;
    } finally {
      // Answered, whichever way: stored, decided before, or put back above.
      // Nothing is left for another page to store (see commit).
      ZC.store.forgetSwipe(state.me.uid, entry.result.uid);
    }

    // Past here the swipe — and any match it created — is in storage. Nothing
    // below may put the card back or claim the swipe was lost, because both
    // would be untrue.
    entry.matched = !!(outcome && outcome.matched);
    entry.matchId = (outcome && outcome.matchId) || null;
    entry.pending = false;

    // The pair already had a decision — from another tab on this deck, or
    // another device — and a recorded decision stands: the store wrote no
    // swipe this time and left the one on record as it was. The deck
    // announced this swipe before it could know, so it says what stands
    // instead. Nor is this swipe counted, or taught to the learning map: both
    // belong to the swipe that was recorded, and the page that recorded it
    // took them then. And it leaves nothing to rewind, because it recorded
    // nothing: rewinding it deleted the decision on record, which after an
    // unmatch put the person back in the deck the unmatch had promised to
    // keep them out of (data-store.js unmatch leaves a pass where the like
    // was). The page that recorded the decision has its own history.
    //
    // Unless the page that recorded it is this one. When a write this deck
    // was told had failed landed after all, the deck put the card back itself
    // and said the swipe did not save. Retried with the same decision, it
    // finds its own first write on record, counted when it landed, since a
    // swipe is stored with its count, so it is taught now like any recorded
    // swipe, and nothing is said. The same goes for a swipe this page noted
    // that another page stored from the note meanwhile (`replayed`): a
    // conversation opened in a new tab stores what this deck still had
    // waiting (see commit). Another tab making that same decision on that
    // same card in between is counted once, by the write that stored it,
    // where it used to be counted twice. A retry with a different decision is
    // told the first one stands, like any other.
    //
    // The same holds when the match check on the decision on record failed:
    // the rejection says what stands, as the answer would have. Only the
    // answer used to be read here, so such a swipe was counted and taught as
    // a new one.
    const tried = putBack[entry.result.uid];
    delete putBack[entry.result.uid];
    const decided = outcome || unchecked;
    const stood = decided && decided.existing ? decided.action : null;
    const own = stood === entry.action && (stood === tried || decided.replayed === true);
    const earlier = stood && !own ? stood : null;
    // This swipe wrote no count. A decision on record that spends nothing
    // from its counter, a pass or a super like for a like, leaves its place in
    // the count empty, so its hold goes now, as a failed write's does. A like
    // on record for a like, or a super like for a super like, this deck's own
    // or not, may stand in that place or not: its hold is marked, and the
    // first read asked for after this answer that is applied, the one below,
    // one asked again after it or a check that comes back first, says which;
    // see `settled`.
    if (earlier && SPEND_FIELD[earlier] !== entry.field) releaseReservation(entry.field, entry.hold);
    else if (stood && entry.hold) entry.hold.found = true;
    if (earlier) {
      // A pass on record is said as a no: it is a pass made in another tab or
      // on another device, or what an unmatch leaves, and the store cannot
      // tell them apart (swipeOk allows no field that would). "Passed on" was
      // false of somebody who had liked, matched and then ended it.
      const did = earlier === 'pass' ? 'said no to' : ACTION_VERB[earlier].toLowerCase();
      const said = 'You had already ' + did + ' ' + ZC.util.isolate(nameOf(entry.result.profile)) +
        ' — that decision stands' + (entry.field ? ', and this one was not counted.' : '.');
      entry.action = earlier;
      const at = state.history.indexOf(entry);
      if (at !== -1) {
        state.history.splice(at, 1);
        updateControls();
      }
      toast(said, 'warn');
      // When the decision on record made a match and the burst below opens,
      // its sentence replaces this one in the deck's live region. The toast
      // is a status region of its own, so it still says this.
      announce(said);
    }

    if (unchecked) {
      // A decision is stored and we never found out whether it was mutual. Say
      // so without claiming either answer. When the decision stored is this
      // swipe, it was spent, and counted with it; when it is an earlier one,
      // the toast above has said so, and "Saved" would be said of a swipe that
      // wrote nothing.
      //
      // The wording has been wrong twice, in opposite directions, and both times
      // because the sentence described something the code did not do.
      //
      // First it said the match "will show up if there is one". Nothing made that
      // true: a match document was only ever written from inside `recordSwipe`, my
      // swipe now exists so `listCandidates` filters this person out of my deck for
      // good, and their swipe is answered so I drop off their who-liked-you list —
      // neither client would call `recordSwipe` for this pair again.
      //
      // Then it said "rewind and swipe again", which was honest about the gap and
      // named a recovery most of the people reading it did not have: rewinds are a
      // premium feature, so `canSpend` refuses one on the free plan, and the deck's
      // history is a per-page array that a navigation empties.
      //
      // Now the store keeps a note of the check it started and finishes it on the
      // next page load, so the sentence can say what actually happens. It is
      // device-local — this browser finishes what this browser began — and that
      // limit is written down in README's Limitations rather than glossed here.
      toast((earlier ? 'We' : 'Saved, but we') +
        ' could not check for a match just then. We will try again next time you open the app.', 'warn');
    }

    if (entry.matched) {
      showMatchBurst(entry.result, entry.matchId);
      if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);
    }
    // The counter went with the swipe, in its transaction. Counting has to be
    // a transaction — two tabs swiping at once must both count — and a
    // transaction commits against the version it read. Any other write to
    // users/{uid} landing in between moves that version, and the emulator
    // answers FAILED_PRECONDITION: a 400 on documents:commit and a console
    // error, on every single like, measured two swipes out of two. The SDK
    // replays and the data is right, which is why it went unnoticed; it was
    // never free. So nothing else of ours may be in flight against that
    // document while it runs: the learning map below waits for it, and the
    // next swipe waits for this one.
    //
    // From here the stored counter says all it ever will about this swipe, so
    // any read asked for from now on gives its hold back as it is applied, and
    // says whether a like found on record stands in its place: the one below,
    // or one asked again after it, or the budget check of a swipe pressed
    // since, whichever is applied first. One asked for before now may have
    // given it back already, its count having reached the like's; see
    // `settled`.
    settleReservation(entry.hold);
    // Then the budgets' read, and the learning map after it, both after the
    // count rather than across it. The read comes first so the map can be built
    // on the table it holds: built on the copy this page loaded with, a swipe
    // here replaced whatever another tab or device had saved since, its likes
    // and its interest updates with it. One read either way, as before, but
    // for a like found on record whose read gave nothing back; the deck is
    // still not waiting, since commit() left persistSwipe unawaited. A pass,
    // with no count to wait for, made its read before its write.
    let stored = entry.field ? await refreshBudgets({ learning: !earlier }) : ahead;
    // A read that failed, or that a newer read overtook, gives nothing back,
    // so it decides nothing about a like found on record, and the next write
    // goes out once this returns. Read again, at most twice, while its hold
    // is held; see `settled`.
    for (let again = 0; again < 2 && entry.hold && entry.hold.found &&
      reserved[entry.field].indexOf(entry.hold) !== -1; again += 1) {
      stored = (await refreshBudgets({ learning: !earlier })) || stored;
    }
    if (!earlier) await persistLearning(entry.result.profile, entry.action, stored);
  }

  /** Undo a failed swipe locally so the deck matches what was actually stored. */
  function restoreEntry(entry) {
    const index = state.history.lastIndexOf(entry);
    if (index !== -1) state.history.splice(index, 1);
    const already = state.queue.some(function (item) { return item.uid === entry.result.uid; });
    if (!already) state.queue.unshift(entry.result);
    renderStack();
  }

  /**
   * Fold a swipe into the adaptive model and save it. Awaited by persistSwipe
   * so the write cannot overlap the usage bump, never by the deck — the
   * affinity map only changes future ranking.
   * @param {Object} candidateDoc the swiped UserDoc
   * @param {'like'|'pass'|'super'} action what happened
   * @param {Object|null} [stored] the table as stored, read after this
   *   swipe's count, or for a pass before its write; the copy in memory
   *   stands in when it could not be read
   * @returns {Promise<void>} settles when the save has landed, or given up
   */
  function persistLearning(candidateDoc, action, stored) {
    if (!ZC.matching || typeof ZC.matching.updateLearning !== 'function') return Promise.resolve();
    let learning;
    try {
      learning = ZC.matching.updateLearning(stored || state.me.learning, candidateDoc, action);
    } catch (err) {
      console.warn('[zc] Learning update skipped:', err);
      return Promise.resolve();
    }
    state.me.learning = learning;
    // saveLearning, not updateUser: the map is already final, so there is
    // nothing to read back and no read-modify-write to protect. updateUser
    // would spend a transaction and rewrite the whole document plus its
    // discovery projection — three writes a swipe, for a field that is not in
    // the projection at all.
    return Promise.resolve()
      .then(function () { return ZC.store.saveLearning(state.me.uid, learning); })
      .catch(function (err) {
        // Losing one swipe's worth of personalisation is not worth a dialog.
        console.warn('[zc] Learning could not be saved:', err);
      });
  }

  /* ------------------------------------------------------------------------
     8. Rewind (Premium, and never across a match)
     ------------------------------------------------------------------------ */

  /**
   * Put the last swipe back on top of the deck.
   * @returns {Promise<void>}
   */
  async function rewind() {
    if (state.busy || state.burst) return;
    const entry = state.history[state.history.length - 1];
    if (!entry) {
      toast('There is nothing to rewind yet.', 'info');
      return;
    }
    if (entry.pending) {
      toast('That swipe is still saving — try the rewind again in a moment.', 'info');
      return;
    }
    // A match is a two-sided event: undoing it would delete a conversation the
    // other person can already see.
    if (entry.matched) {
      toast('Rewind cannot undo a match — you two already have a conversation.', 'warn');
      announce('Rewind refused: the last swipe created a match.');
      return;
    }

    state.busy = true;
    let undone = false;
    try {
      const budget = await checkBudget('rewinds');
      state.budget.rewinds = budget;
      if (!budget.allowed) {
        state.busy = false;
        await offerPremiumRewind(budget);
        return;
      }

      // The deletion is the only write that decides what the deck holds, so the
      // queue and the screen are brought back into step the instant it lands.
      // Anything after it that fails can no longer leave the user liking a card
      // they were never shown.
      const outcome = await ZC.store.undoSwipe(state.me.uid, entry.result.uid);

      // The guard above reads `entry.matched`, which was stamped when the swipe
      // was saved and is right about that moment only. If they liked back in
      // between, the match — and anything either of you has said in it — exists
      // now, and the store is what noticed. Nothing was deleted; the entry is
      // corrected so the cheap check is right from here on, and the rewind is
      // not counted, because none was spent.
      if (!outcome || outcome.ok === false) {
        entry.matched = true;
        toast(ZC.util.isolate(nameOf(entry.result.profile)) + ' liked you back — rewind cannot undo a match.', 'warn');
        announce('Rewind refused: that swipe has become a match.');
        if (ZC.app && typeof ZC.app.refreshBadges === 'function') ZC.app.refreshBadges(true);
        return;
      }
      undone = true;
      state.history.pop();
      state.queue.unshift(entry.result);
      renderStack();
      announce('Rewound. ' + nameOf(entry.result.profile) + ' is back on top of your deck.');
      toast(ZC.util.isolate(nameOf(entry.result.profile)) + ' is back.', 'success');

      // The counter is the cheap half: a rewind that goes uncounted costs
      // nobody anything, so its failure is reported and nothing is rolled back.
      try {
        await ZC.store.bumpUsage(state.me.uid, 'rewinds', 1);
      } catch (err) {
        console.warn('[zc] The rewind count could not be updated:', err);
        toast('Your rewind count could not be updated. The rewind itself went through.', 'warn');
      }
      refreshBudgets();
    } catch (err) {
      console.warn('[zc] Rewind failed:', err);
      if (undone) {
        // The swipe is already deleted from storage; the deck must show that
        // whatever else went wrong, and the message must not deny it.
        renderStack();
        toast('The rewind went through, but the rest of the update did not. ' +
          ZC.util.isolate(nameOf(entry.result.profile)) + ' is back on top.', 'warn');
      } else {
        toast('Could not rewind that swipe. Nothing has changed.', 'error');
      }
    } finally {
      state.busy = false;
    }
  }

  /**
   * Explain why a rewind was refused, and offer the upgrade page when the
   * reason is the plan rather than the daily count.
   * @param {{limit:number, plan:string}} budget the canSpend answer
   * @returns {Promise<void>}
   */
  async function offerPremiumRewind(budget) {
    if (budget.limit !== 0) {
      toast('That is all your rewinds for today. They reset at midnight.', 'warn');
      announce('Rewind unavailable: your daily rewinds are used up.');
      return;
    }
    announce('Rewind is a Premium feature.');
    if (!ZC.ui || typeof ZC.ui.modal !== 'function') {
      toast('Rewind is a Premium feature.', 'warn');
      return;
    }
    state.modalOpen = true;
    const choice = await ZC.ui.modal({
      title: 'Rewind is a Premium feature',
      body: 'Free accounts get one pass at each profile. Premium adds unlimited rewinds, unlimited ' +
        'likes and five super likes a day.\nPremium here is a local simulation — no payment is taken ' +
        'and no card details are collected. It exists so the limits can be tried out honestly.',
      actions: [
        { id: 'close', label: 'Not now', variant: 'ghost' },
        { id: 'plans', label: 'Compare plans', variant: 'primary' }
      ]
    });
    state.modalOpen = false;
    if (choice === 'plans') window.location.href = 'subscription.html';
    else showHeldBurst();
  }

  /* ------------------------------------------------------------------------
     9. The details panel — the whole explanation, not just the headline
     ------------------------------------------------------------------------ */

  /** One "Shared interests … 74%" row of the score breakdown. */
  function breakdownRow(label, value, weight) {
    const pct = Math.round(ZC.util.clamp(value, 0, 1) * 100);
    return el('div', { class: 'spread' }, [
      el('span', { text: label }),
      el('span', { class: 'text-muted', text: pct + '% · weight ' + Math.round(weight * 100) + '%' })
    ]);
  }

  /** Fill the details panel from the live card. */
  function renderDetails() {
    if (!detailsBodyEl) return;
    while (detailsBodyEl.firstChild) detailsBodyEl.removeChild(detailsBodyEl.firstChild);

    const result = state.queue[0];
    if (!result) {
      detailsBodyEl.appendChild(el('p', { class: 'text-muted', text: 'There is no card to explain right now.' }));
      return;
    }

    const doc = result.profile;
    const p = prof(doc);
    const score = Math.round(Number(result.score) || 0);
    const band = ZC.matching.compatibilityLabel(result.score);

    // Headline: who, how compatible, and the engine's one-sentence summary.
    // The name, and the bio further down, are drawn in their own direction,
    // as on the card (see buildMessage in matches.js). With the page's
    // left-to-right, "נועה ל." had its period drawn first here, and a Hebrew
    // bio read from its last clause to its first, at 1280x800, 390x844 and
    // 375x667. A card under 460px tall, 364px at 375x667, drops its bio, so
    // there this panel is the only place the deck shows it. A name with no
    // space to break at is broken at the panel's edge (.wrap-anywhere in
    // style.css): 40 "W" ran to x=711 at 390x844, and the page with it.
    const ring = el('span', { class: 'match-score-ring' }, [
      el('span', { class: 'match-score-value', text: String(score) })
    ]);
    ring.style.setProperty('--pct', String(ZC.util.clamp(score, 0, 100)));
    detailsBodyEl.appendChild(el('div', { class: 'spread' }, [
      el('div', {}, [
        el('strong', { class: 'wrap-anywhere', text: nameOf(doc), attrs: { dir: 'auto' } }),
        el('p', { class: 'text-muted', text: band.label })
      ]),
      el('span', { class: 'match-score' }, [ring, el('span', { text: 'match' })])
    ]));

    if (typeof ZC.matching.explain === 'function') {
      detailsBodyEl.appendChild(el('p', { text: ZC.matching.explain(result) }));
    }

    // Every reason, not just the three that fit on the card.
    const reasons = Array.isArray(result.reasons) ? result.reasons : [];
    if (reasons.length) {
      detailsBodyEl.appendChild(el('div', { class: 'reasons' }, reasons.map(function (reason) {
        return el('p', { class: 'reason' }, [
          el('span', { class: 'reason-icon', text: reason.icon || '•', attrs: { 'aria-hidden': 'true' } }),
          el('span', { text: reason.text || '' })
        ]);
      })));
    }

    if (typeof p.bio === 'string' && p.bio.trim()) {
      detailsBodyEl.appendChild(el('p', { class: 'details-bio', text: p.bio.trim(), attrs: { dir: 'auto' } }));
    }

    // Interests, with the shared ones marked rather than merely coloured.
    const shared = (result.shared && Array.isArray(result.shared.interests)) ? result.shared.interests : [];
    const interests = orderedInterests(result);
    if (interests.length) {
      detailsBodyEl.appendChild(el('p', { class: 'text-muted', text: 'Their interests — ticked ones you picked too:' }));
      detailsBodyEl.appendChild(el('div', { class: 'chip-group' }, interests.map(function (slug) {
        const tag = tagOf(slug);
        const isShared = shared.indexOf(slug) !== -1;
        return el('span', {
          class: 'chip' + (isShared ? ' is-selected' : ''),
          text: (tag.emoji ? tag.emoji + ' ' : '') + tag.label
        }, [
          // The CSS tick is decoration; this is what a screen reader hears.
          isShared ? el('span', { class: 'sr-only', text: ' — you both like this' }) : null
        ]);
      })));
    }

    // The numbers behind the score, less the age and the distance of somebody
    // who keeps them off their card. Both still count ("turning them off
    // changes what people read, not who you are shown to", profile.html), and
    // the engine leaves them out of the reasons for that (buildReasons in
    // matching-engine.js), but their rows here printed each to the per cent.
    // The age term falls 5% for each year between the two ages, to 0% at 20
    // years apart, so "Age 100%" told a viewer who knows their own age how old
    // somebody is who asked not to show it; "Distance 100%", under a 500 km
    // limit, that they are within 15 km. Measured in demo mode with an account
    // that turned both switches off in the profile editor, 31 and in Portland
    // as the demo account is: its card showed no age, no distance and neither
    // reason, and this panel said "Distance 100%" and "Age 100%", at 390x844
    // and at 1280x800. The line under the rows says that the two still count.
    const weights = (ZC.matching && ZC.matching.DEFAULT_WEIGHTS) || {};
    const breakdown = result.breakdown || {};
    const kept = { age: p.showAge === false, distance: p.showDistance === false };
    const rows = COMPONENT_LABELS.filter(function (item) {
      return typeof breakdown[item.key] === 'number' && !kept[item.key];
    }).map(function (item) {
      return breakdownRow(item.label, breakdown[item.key], Number(weights[item.key]) || 0);
    });
    if (rows.length) {
      detailsBodyEl.appendChild(el('hr', { class: 'divider' }));
      detailsBodyEl.appendChild(el('p', { class: 'text-muted', text: 'How the ' + score + '% was built:' }));
      detailsBodyEl.appendChild(el('div', { class: 'stack stack-sm' }, rows));
      let note = '';
      if (kept.age && kept.distance) {
        note = 'Their age and their distance count as well, but they keep both off their card, so neither is shown here.';
      } else if (kept.age || kept.distance) {
        note = 'Their ' + (kept.age ? 'age' : 'distance') + ' counts as well, but they keep it off their card, so it is not shown here.';
      }
      if (note) detailsBodyEl.appendChild(el('p', { class: 'text-muted', text: note }));
    }

    // Context that is not part of the score but is worth knowing. The label
    // is what they wrote, quoted in a sentence of ours, so it is set apart
    // (ZC.util.isolate) and drawn in its own direction. With nothing around
    // it, "תל אביב, Israel" took the sentence's left-to-right and read
    // "Israel , תל אביב" from the right, where its reader starts. It is
    // quoted only when it shows something (ZC.util.visibleText): stored as
    // U+001F alone, which the store reads as a space, the line read "4 km
    // away · Based in  · Active 3h ago", at 390x844 and at 1280x800, and so
    // did U+200F alone, which the store keeps.
    const facts = [];
    const where = distanceText(result);
    if (where) facts.push(where);
    if (p.location && ZC.util.visibleText(p.location.label)) facts.push('Based in ' + ZC.util.isolate(p.location.label));
    const seen = activeText(doc);
    if (seen) facts.push(seen);
    if (facts.length) detailsBodyEl.appendChild(el('p', { class: 'text-muted', text: facts.join(' · ') }));
  }

  /**
   * Show or hide the full explanation for the live card.
   * @param {boolean} [force] true to open, false to close, omitted to toggle
   * @returns {void}
   */
  function toggleDetails(force) {
    if (!detailsEl) return;
    const open = force === undefined ? !state.detailsOpen : !!force;
    if (open === state.detailsOpen) return;
    if (open && !state.queue.length) return;
    state.detailsOpen = open;
    detailsEl.classList.toggle('hidden', !open);
    if (buttons.info) buttons.info.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      renderDetails();
      detailsEl.focus();
      announce('Full explanation shown.');
    } else {
      const card = topCard();
      if (card && typeof card.focus === 'function') card.focus();
      announce('Full explanation hidden.');
    }
  }

  /* ------------------------------------------------------------------------
     10. The match burst
     ------------------------------------------------------------------------ */

  // A match that answered while one of this page's dialogs was open, waiting
  // for that dialog to close.
  let heldBurst = null;

  /**
   * Raise the overlay for a match that waited on a dialog. Called as the
   * dialog closes, by whatever opened it, once the dialog has given the focus
   * back: the overlay then takes it from there.
   * @returns {void}
   */
  function showHeldBurst() {
    const held = heldBurst;
    heldBurst = null;
    if (held) showMatchBurst(held.result, held.matchId);
  }

  /**
   * Celebrate a mutual like and hand over three openers built from what the
   * two of you actually share. Focus is trapped until it closes.
   * @param {Object} result the matched candidate's ranking result
   * @param {string|null} matchId the id of the conversation just created
   * @returns {void}
   */
  function showMatchBurst(result, matchId) {
    const other = result.profile;
    // A second match while the first overlay is still up, or still waiting to
    // go up: say it rather than stacking two dialogs on top of each other.
    if (state.burst || heldBurst) {
      toast('It is also a match with ' + ZC.util.isolate(nameOf(other)) + '. Both are waiting in Matches.', 'success');
      return;
    }
    // Opened over one of this page's dialogs, the overlay covered the dialog
    // while the dialog's focus trap kept the keyboard: what was on screen and
    // what the keys reached were two different things, and Escape closed the
    // one underneath. So it waits for the dialog to close; see showHeldBurst.
    if (state.modalOpen) {
      heldBurst = { result: result, matchId: matchId };
      return;
    }
    const otherName = nameOf(other);
    const titleId = 'zc-match-' + ZC.util.uid();
    const opener = document.activeElement;

    // An opener that quotes the place they wrote sets it apart, as the name
    // is set apart (see nameOf): in "What’s the best thing about תל אביב,
    // Israel?" the place read "Israel , תל אביב" from the right at 1280x800,
    // and ", תל אביב Israel" at 390x844, where the line broke inside it. The
    // marks go into the box with the opener, so the message it becomes draws
    // the place the same way. The marks are text in the box: a Backspace past
    // the "?" removed the closing one, which shows nothing, and what was typed
    // after it went inside the place's isolate, where a "!" typed there was
    // drawn in front of the place, at its left, at 1280x800. The box now keeps
    // the marks paired as it is edited (keepMarksPaired in matches.js): that
    // Backspace takes the place's last letter, and the "!" goes after the
    // place.
    let lines = [];
    try {
      lines = ZC.matching.icebreakers(state.me, other, { count: 3, quote: ZC.util.isolate }) || [];
    } catch (err) {
      console.warn('[zc] Icebreakers unavailable:', err);
    }

    const conversationHref = matchId ? 'matches.html?m=' + encodeURIComponent(matchId) : 'matches.html';

    const inner = el('div', { class: 'match-burst-inner' }, [
      el('div', { class: 'match-avatars' }, [
        el('img', {
          class: 'match-avatar',
          attrs: { src: ZC.util.photoOf(state.me), alt: '', 'aria-hidden': 'true' },
          on: { error: ZC.util.photoFallback(state.me) }
        }),
        el('img', {
          class: 'match-avatar',
          attrs: { src: ZC.util.photoOf(other), alt: '', 'aria-hidden': 'true' },
          on: { error: ZC.util.photoFallback(other) }
        })
      ]),
      el('div', { class: 'match-copy' }, [
        el('h2', { text: 'It\'s a match!', attrs: { id: titleId } }),
        el('p', { text: 'You and ' + ZC.util.isolate(otherName) + ' both said yes. Here are openers built from what the two of you actually have in common.' })
      ]),
      lines.length ? el('ul', { class: 'icebreakers' }, lines.map(function (line) {
        return el('li', {}, [
          el('a', {
            class: 'icebreaker',
            text: line,
            attrs: {
              href: matchId
                ? 'matches.html?m=' + encodeURIComponent(matchId) + '&draft=' + encodeURIComponent(line)
                : 'matches.html'
            }
          })
        ]);
      })) : null,
      el('a', { class: 'btn btn-secondary btn-block', attrs: { href: conversationHref }, text: 'Open the conversation' }),
      el('button', {
        class: 'btn btn-ghost btn-block',
        attrs: { type: 'button' },
        text: 'Keep swiping',
        on: { click: function () { closeBurst(); } }
      })
    ]);

    const overlay = el('div', {
      class: 'match-burst',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }
    }, [inner]);

    // Escape closes it wherever the focus is, which is why it is heard on the
    // document. A click on the overlay's text, where nothing can take the
    // focus, leaves the focus on <body>: a handler on the overlay never heard
    // that Escape, and the deck's own stands down while an overlay is up, so
    // Escape did nothing until the focus was tabbed back into the overlay.
    // closeBurst removes it. A repeat is not a fresh press, by the same rule
    // the deck's own keys keep: an overlay that waited on the shortcuts dialog
    // goes up during the keydown that closes the dialog, so an Escape held a
    // moment too long closed the overlay on its first repeat, before anybody
    // had seen its openers.
    function onEscape(event) {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      closeBurst();
    }
    document.addEventListener('keydown', onEscape);

    // Tab cycles inside the overlay.
    overlay.addEventListener('keydown', function (event) {
      if (event.key !== 'Tab') return;
      const focusables = $$('a[href], button:not([disabled])', overlay);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    // The rest of the run of presses that raised it answers nothing in it, as
    // in a dialog (ZC.ui.modal in utils.js). The overlay goes up as the like's
    // write answers, over ♥: measured in demo mode with a liker on top of the
    // deck, a double-click on ♥ liked and raised the overlay with its first
    // click, and its second, `detail` 2, closed the overlay before anybody had
    // seen its openers, on "Keep swiping" at 390x844 and on the surround at
    // 1280x800. Four quick taps on ♥ at 390x844 with touch on, which Chromium
    // counts 1, 2, 3 and 1, closed it with the fourth, on "Keep swiping", and
    // the same counts sent with the mouse did at both sizes. Two taps on ♥
    // 100 ms apart, the second 21 or 30px off, which Chromium counts 1 and 1,
    // closed it with the second, on "Keep swiping" too. With the mouse, a drag
    // of the card 180px to the right raised it 6 to 12 ms after the drag was
    // let up, under the pointer, and a press counted 1 where the drag was let
    // up, 100 ms after, closed it at 390x844 and took the focus out of it at
    // 1280x800. A finger's swipe of the card 150px to the right raised it
    // under the finger, and a tap where the finger lifted, 192 to 341 ms
    // after, opened the conversation from the opener it landed on, at 390x844
    // with touch on; lifted on "Keep swiping", the tap closed it. So until a
    // press begins a click in it, the presses of a run begun before it went
    // up are let go after preventDefault, closing nothing and moving no focus,
    // and their clicks are stopped before they reach a button or an opener
    // (ZC.ui.leftOverPresses says which presses those are, a finger's drag
    // among them).
    const leftOver = ZC.ui.leftOverPresses();
    overlay.addEventListener('mousedown', function (event) {
      if (leftOver.press(event)) event.preventDefault();
    }, true);
    overlay.addEventListener('click', function (event) {
      if (!leftOver.click(event)) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    // Clicking the surround dismisses it, the same as "Keep swiping".
    overlay.addEventListener('mousedown', function (event) {
      if (event.target === overlay && !leftOver.press(event)) closeBurst();
    });

    /**
     * Tear the overlay down and give focus back to whatever opened it. The
     * swiped card is already gone by the time a match is known, so on a drag
     * the "opener" is <body> — which is in the document and would swallow the
     * focus. The deck is the honest destination in that case.
     */
    function closeBurst() {
      if (state.burst !== overlay) return;
      state.burst = null;
      document.removeEventListener('keydown', onEscape);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      const card = topCard();
      const restorable = opener && opener !== document.body &&
        typeof opener.focus === 'function' && document.contains(opener);
      if (restorable) opener.focus();
      else if (card && typeof card.focus === 'function') card.focus();
    }

    document.body.appendChild(overlay);
    state.burst = overlay;
    announce('It is a match with ' + otherName + '. Three openers are ready.');

    const firstFocusable = $('a[href], button:not([disabled])', overlay);
    if (firstFocusable && typeof firstFocusable.focus === 'function') firstFocusable.focus();
  }

  /* ------------------------------------------------------------------------
     11. Keyboard
     ------------------------------------------------------------------------ */

  /** True when the keystroke belongs to a text field rather than the deck. */
  function isTyping(target) {
    if (!target || !target.tagName) return false;
    const tag = target.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
  }

  /** Every shortcut, in the order the modal lists them. */
  const SHORTCUTS = [
    { keys: '←', what: 'Pass on this profile' },
    { keys: '→', what: 'Like this profile' },
    { keys: '↑', what: 'Super like this profile' },
    { keys: 'Z', what: 'Rewind the last swipe (Premium, and never across a match)' },
    { keys: 'I', what: 'Show or hide the full explanation' },
    { keys: 'Enter', what: 'Show or hide the full explanation' },
    { keys: 'Esc', what: 'Close the explanation, a dialog or the match overlay' },
    { keys: 'Tab', what: 'Move between the action buttons and the card' },
    { keys: '?', what: 'Open this list' }
  ];

  /** The shortcuts dialog — and the promise that this deck needs no pointer. */
  async function showShortcuts() {
    if (!ZC.ui || typeof ZC.ui.modal !== 'function' || state.modalOpen) return;
    const body = el('div', { class: 'stack stack-sm' }, [
      el('p', {
        text: 'The deck is fully operable from the keyboard alone: every drag gesture and every button ' +
          'below the cards has a key, and the card itself is focusable.'
      }),
      el('div', { class: 'stack stack-sm' }, SHORTCUTS.map(function (row) {
        return el('div', { class: 'spread' }, [
          el('kbd', { text: row.keys }),
          el('span', { text: row.what })
        ]);
      }))
    ]);
    state.modalOpen = true;
    try {
      await ZC.ui.modal({
        title: 'Keyboard shortcuts',
        body: body,
        actions: [{ id: 'ok', label: 'Got it', variant: 'primary' }]
      });
    } finally {
      state.modalOpen = false;
      showHeldBurst();
    }
  }

  /**
   * Global shortcut handler. It stands down whenever something else owns the
   * keyboard: a text field, a modal, the match overlay, or, for the arrow
   * keys, the full explanation while the focus is in it. A key held down acts
   * once, however long it is held.
   * @param {KeyboardEvent} event the keydown
   * @returns {void}
   */
  function onKeydown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (isTyping(event.target)) return;
    if (state.burst || state.modalOpen || $('.modal-backdrop')) return;

    const key = event.key;

    // The full explanation is a page to read, and "I" puts the focus in it, so
    // the arrows there are the reader's. ArrowDown, which the deck does not
    // bind, already scrolled it; ArrowUp was the super like, and spent the free
    // plan's one a day on the person being read about, with no rewind on that
    // plan to take it back. Left to the browser, both scroll.
    if (/^Arrow/.test(key) && detailsEl && detailsEl.contains(event.target)) return;

    // One press, one action. Holding a key makes the operating system send its
    // keydown again, many times a second, with `repeat` set, and the deck took
    // each of those as a fresh swipe whenever it was free to: a held ← passed a
    // profile per repeat, faster than anybody could see them, and a held → went
    // on spending likes, neither of which the free plan can rewind. Enter is
    // included because Chromium, at least, clicks a focused button again on
    // every repeated Enter, so a held Enter on Like did the same by another
    // road. The repeats are swallowed, not just ignored, so a held arrow does
    // not go on to scroll the page instead.
    if (event.repeat) {
      if (/^(ArrowLeft|ArrowRight|ArrowUp|z|Z|i|I|Enter)$/.test(key)) event.preventDefault();
      return;
    }

    if (key === 'Escape' && state.detailsOpen) {
      event.preventDefault();
      toggleDetails(false);
      return;
    }
    if (key === '?') {
      event.preventDefault();
      showShortcuts();
      return;
    }
    if (key === 'z' || key === 'Z') {
      event.preventDefault();
      rewind();
      return;
    }
    if (key === 'i' || key === 'I') {
      event.preventDefault();
      toggleDetails();
      return;
    }
    // Enter is left alone on buttons and links, where the browser already
    // means something sensible by it.
    if (key === 'Enter') {
      if (event.target && event.target.closest && event.target.closest('a[href], button')) return;
      event.preventDefault();
      toggleDetails();
      return;
    }
    if (key === 'ArrowLeft') {
      event.preventDefault();
      commit('pass');
      return;
    }
    if (key === 'ArrowRight') {
      event.preventDefault();
      commit('like');
      return;
    }
    if (key === 'ArrowUp') {
      event.preventDefault();
      commit('super');
    }
  }

  /* ------------------------------------------------------------------------
     12. Loading and boot
     ------------------------------------------------------------------------ */

  /**
   * Whether this account's plan ranks with the adaptive term. Read from the
   * plan's `adaptiveWeights` in ZC.config.limits — the table the plans page
   * prints — rather than from the plan's name, so the deck cannot rank one way
   * while that page tells the person the other.
   * @returns {boolean}
   */
  function adaptiveRanking() {
    return !!(ZC.config && ZC.config.planAllows(state.me, 'adaptiveWeights'));
  }

  /**
   * Fetch the candidate pool, build the TF-IDF corpus from it and rank it.
   * Adaptive weighting is on only where the plan's limits say so — Premium,
   * as shipped — so free accounts are scored on the fixed weights only.
   * @param {{reread?:boolean}} [options] `reread` reads the account again
   *   before ranking, which "Check again" and Retry ask for
   * @returns {Promise<void>}
   */
  async function load(options) {
    state.loading = true;
    state.error = null;
    state.queue = [];
    state.history = [];
    toggleDetails(false);
    renderStack();
    announce('Loading your deck…');

    try {
      // The engine ranks with `state.me`, and until `onAccountDoc` took them
      // up, nothing changed its preferences, profile or block list after the
      // page started. Its age, gender and distance filters are mutual, so they
      // read the profile there (my age, gender and place) as well as the
      // preferences. With the age range narrowed to 18 in Settings in another
      // tab, the deck reloaded empty, and the range widened to 100 there,
      // "Check again" went on saying "That is everyone for now", pressed twice,
      // where a reload dealt three cards: in demo mode the engine dropped all
      // 29 people the store handed it, 25 on age. Against the emulators it
      // stayed empty the same way, and so it did with the range widened from
      // a second device. Taking up the preferences alone left the profile
      // behind. With the birthdate saved as 1927 in a profile tab (age 99,
      // past every seed candidate's range), the deck reloaded empty, and the
      // birthdate put back, the engine was still handed 99 and dropped all 29
      // again; so it was with a gender changed and changed back, and with a
      // place cleared under a 1 km limit. Against the emulators the birthdate
      // did the same. A discovery or profile save tells no other tab, and
      // another device can tell no tab at all, so "Check again" reads the
      // account again first, one more read of users/{uid}, and `onAccountDoc`
      // takes up everything in it a load ranks with but the learning. The
      // first load ranks with the copy the page's guard has just read. A
      // Retry reads the account again too; `retry` says why.
      if (options && options.reread && typeof ZC.auth.refresh === 'function') await ZC.auth.refresh();
      // The swipes an earlier page of this device announced and did not live
      // to store are stored first, and counted, so that their cards are not
      // dealt again and the budgets read below include them (see commit).
      // Free when nothing is owed; a swipe still owed after a failure keeps its
      // card out of the list all the same (data-store.js listCandidates).
      // When swipes are owed, the first card waits for them: round 31's review,
      // against the emulators with the rules and 150 ms of latency, saw it at
      // 6.0 s on a reload straight after a ten-like run with nine notes left,
      // all ten counted, where a plain reload showed it at 2.0 s.
      await ZC.store.finishOwedSwipes(state.me.uid).catch(function () {});
      const candidates = await ZC.store.listCandidates(state.me.uid, { limit: CANDIDATE_LIMIT });
      const list = Array.isArray(candidates) ? candidates : [];
      // The corpus includes me: my own bio is one more document for the IDF
      // table, which is what makes rare words count for more.
      const corpus = ZC.matching.buildCorpus(list.concat([state.me]));
      const ranked = ZC.matching.rankCandidates(state.me, list, {
        corpus: corpus,
        now: new Date().toISOString(),
        adaptive: adaptiveRanking()
      });
      state.queue = Array.isArray(ranked) ? ranked : [];
      state.loading = false;
      renderStack();
      announce(state.queue.length
        ? state.queue.length + ' profiles ranked. ' + nameOf(state.queue[0].profile) + ' is on top at ' +
          Math.round(state.queue[0].score) + '% match.'
        : 'No profiles match your filters right now.');
    } catch (err) {
      console.error('[zc] The deck failed to load:', err);
      state.loading = false;
      state.error = err;
      renderStack();
      announce('Your deck could not load. Use the Retry button to try again.');
      toast('Your deck could not load.', 'error');
    }

    refreshBudgets();
  }

  /** Wire the buttons and the global keyboard handler exactly once. */
  function wireControls() {
    if (buttons.pass) buttons.pass.addEventListener('click', function () { commit('pass'); });
    if (buttons.like) buttons.like.addEventListener('click', function () { commit('like'); });
    if (buttons.super) buttons.super.addEventListener('click', function () { commit('super'); });
    if (buttons.rewind) buttons.rewind.addEventListener('click', function () { rewind(); });
    if (buttons.info) buttons.info.addEventListener('click', function () { toggleDetails(); });
    if (buttons.shortcuts) buttons.shortcuts.addEventListener('click', function () { showShortcuts(); });
    document.addEventListener('keydown', onKeydown);
    // Back to the tab, perhaps on a later day; see `watchDay`. `pageshow` is
    // for a page the browser kept whole in its back/forward cache.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'hidden') watchDay();
    });
    window.addEventListener('pageshow', function () { watchDay(); });
  }

  /**
   * Start the page: require a finished profile, then rank and render.
   * @returns {Promise<void>}
   */
  async function boot() {
    renderStack();
    if (!ZC.auth || typeof ZC.auth.requireProfile !== 'function' || !ZC.store || !ZC.matching) {
      state.loading = false;
      state.error = new Error('The app scripts did not all load.');
      renderStack();
      return;
    }
    try {
      // Redirects (and never resolves) when signed out or still onboarding,
      // and waits while offline for a profile it could not read; see
      // ZC.app.whileOffline, which says so meanwhile.
      const guard = ZC.auth.requireProfile();
      if (ZC.app && typeof ZC.app.whileOffline === 'function') {
        ZC.app.whileOffline(guard, 'You are offline. Your deck is waiting for the connection to come back.');
      }
      const me = await guard;
      if (!me) return;
      state.me = me;
      wireControls();
      if (typeof ZC.auth.onChange === 'function') ZC.auth.onChange(onAccountDoc);
      await load();
    } catch (err) {
      // The guard rejects when the profile could not be read while online
      // (auth.js). The error's Retry is then the way on, and with no profile
      // in `state.me` it loads the page again; see `retry`.
      console.error('[zc] The dashboard could not start:', err);
      state.loading = false;
      state.error = err;
      renderStack();
    }
  }

  // app.js resolves this once the DOM and the first auth state are settled.
  if (ZC.app && typeof ZC.app.onReady === 'function') {
    ZC.app.onReady(function () { return boot(); });
  } else {
    boot();
  }
})();
