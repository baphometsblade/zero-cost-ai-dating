/* The accessibility this project claims in prose.

   The README says the app "respects `prefers-reduced-motion`" and "is fully
   operable from the keyboard"; docs/ARCHITECTURE.md lists focus-trapping among
   the utilities. All of it was true, and none of it was executed — the deck's
   arrow keys were the only keyboard behaviour any test touched. An audit that
   nothing runs is the same kind of claim this repository spent a round making
   enforceable everywhere else, so here it is, run.

   Writing it found the place where the claim had already stopped being true,
   and the shape of it is worth stating exactly, because the first reading was
   wrong. Opening a conversation repaints the left pane and destroys the row
   the click came from, so focus falls to <body> unless something moves it.
   Something did: one line at the end of openMatch() — guarded by isWide().

   So the desktop was fine and the phone was not, which is the wrong way
   round. On a phone the list is *replaced* by the conversation, so a keyboard
   or switch user was returned to the top of a document whose visible half no
   longer contained their focus at all, with only the live region to tell them
   anything had happened. The guard has been replaced by one that asks whether
   a person actually activated a row — which also stops a `?m=` deep link from
   dropping the caret into a text field on a page somebody merely followed a
   link to. The last two checks of the pane-swap section are that fix, and
   they fail on both viewports without it.

   A later audit found a second fault, in what a screen reader is told rather
   than in where focus goes. The daily-limit banner was itself a polite live
   region, and its countdown rewrites it every second, so every tick was a
   change inside a live region — in the last hour before midnight, a
   different sentence each time. The banner section at the end moves the
   clock into that hour, and its three checks fail on both viewports without
   the fix.

   What this spec deliberately does not do is score the pages against a rules
   engine. Every check below is a specific promise made in the documentation or
   a specific way a keyboard or screen-reader user gets stranded — a number
   out of a hundred would be less honest and much harder to act on. */
'use strict';

/** Pages that must each stand on their own for a screen reader. */
const PAGES = ['index.html', 'companions.html', 'companions/maya-okonkwo.html',
  'chat.html', 'create.html', 'plans.html', 'account.html', 'owner.html',
  'terms.html', 'privacy.html', 'refunds.html', 'safety.html',
  // The demo's come last, because the checks below go on from a page of it.
  'swipe.html', 'auth.html', 'dashboard.html', 'profile.html', 'matches.html',
  'settings.html', 'subscription.html'];

/**
 * The live regions: elements whose changes a screen reader reads out without
 * being asked. By the aria-live attribute, by the roles that are live without
 * one, and <output>, whose implicit role is status.
 */
const LIVE_REGIONS = '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="log"], output';

/**
 * The roles the browser's own accessibility tree gives an element and its
 * children, rather than the ones the markup suggests. Read over CDP, which is
 * Chromium's, and Chromium is the only browser e2e/run.js launches.
 * @param {Object} page Playwright page
 * @param {string} selector the element to read
 * @returns {Promise<{role:string, children:string[]}|null>} null when nothing
 *   matches the selector, or when the browser's answer holds no node for the
 *   match. Otherwise the match's role in the browser's accessibility tree, and
 *   the roles of that node's children in the same tree, in its order, with '?'
 *   for a child the answer holds no node for. The tree is not the DOM, and this
 *   says nothing about the DOM: the tree can leave a DOM child out or list it
 *   as 'none', and a match hidden from a screen reader can come back as 'none'
 *   and still list children. Callers that rely on more than this say why.
 */
async function axChildRoles(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const doc = await cdp.send('DOM.getDocument', { depth: 0 });
    const found = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: selector });
    if (!found.nodeId) return null;
    const described = await cdp.send('DOM.describeNode', { nodeId: found.nodeId });
    const tree = await cdp.send('Accessibility.getPartialAXTree', { nodeId: found.nodeId, fetchRelatives: true });
    const byId = function (id) { return tree.nodes.filter(function (node) { return node.nodeId === id; })[0]; };
    const self = tree.nodes.filter(function (node) { return node.backendDOMNodeId === described.node.backendNodeId; })[0];
    if (!self) return null;
    return {
      role: self.role ? self.role.value : '',
      children: (self.childIds || []).map(function (id) {
        const child = byId(id);
        return child && child.role ? child.role.value : '?';
      })
    };
  } finally {
    await cdp.detach();
  }
}

/**
 * What the browser's own accessibility tree says of one element: its name,
 * the description a screen reader reads after it, and whether it is invalid.
 * Read over CDP, as axChildRoles reads roles.
 * @param {Object} page Playwright page
 * @param {string} selector the element to read
 * @returns {Promise<{name:string, description:string, invalid:string}|null>}
 *   null when nothing matches the selector, or when the browser's answer
 *   holds no node for the match. Otherwise what the match's node in the tree
 *   holds, with '' for anything it has no value for; invalid is the tree's
 *   own token, 'false' for a control that is not invalid and 'true' for one
 *   that is.
 */
async function axDescription(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const doc = await cdp.send('DOM.getDocument', { depth: 0 });
    const found = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: selector });
    if (!found.nodeId) return null;
    const described = await cdp.send('DOM.describeNode', { nodeId: found.nodeId });
    const tree = await cdp.send('Accessibility.getPartialAXTree', { nodeId: found.nodeId, fetchRelatives: false });
    const self = tree.nodes.filter(function (node) { return node.backendDOMNodeId === described.node.backendNodeId; })[0];
    if (!self) return null;
    const invalid = (self.properties || []).filter(function (prop) { return prop.name === 'invalid'; })[0];
    return {
      name: self.name ? self.name.value : '',
      description: self.description ? self.description.value : '',
      invalid: invalid && invalid.value ? String(invalid.value.value) : ''
    };
  } finally {
    await cdp.detach();
  }
}

/**
 * Describe whatever currently has focus, in terms a failure message can use.
 * @param {Object} page Playwright page
 * @returns {Promise<Object>} tag, accessible-ish name, and where it sits
 */
function activeElement(page) {
  return page.evaluate(function () {
    const node = document.activeElement;
    if (!node || node === document.body) return { tag: 'BODY', isBody: true, name: '' };
    return {
      tag: node.tagName,
      isBody: false,
      id: node.id || '',
      name: (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 40),
      inModal: !!(node.closest && node.closest('.modal-backdrop')),
      inChat: !!(node.closest && node.closest('#chat-pane'))
    };
  });
}

module.exports = {
  title: 'Accessibility: the promises the docs make, executed',
  viewports: ['mobile', 'desktop'],

  async run(t, page, ctx) {
    const h = ctx.harness;
    await h.signIn(page, ctx.base);

    /* ---- every page stands on its own ---- */

    const structural = [];
    const unnamed = [];
    // Each page once its scripts have run: loader.js runs them after
    // DOMContentLoaded (docs/ARCHITECTURE.md §2), and the window's `load`
    // waits for them. The sign-in page sends a signed-in visitor on to the
    // deck, so it is read in a session of its own, signed out, as the person
    // it is for sees it: read in this one, it was whichever page was there
    // when the read came, and a read that came as it went failed outright.
    const guest = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      for (const name of PAGES) {
        const tab = name === 'auth.html' ? guest.page : page;
        await tab.goto(ctx.base + '/' + name, { waitUntil: 'load' });
        await tab.waitForSelector('main, [role="main"]', { timeout: 5000 }).catch(function () {});
        const report = await tab.evaluate(function () {
          const out = { main: document.querySelectorAll('main, [role="main"]').length, h1: document.querySelectorAll('h1').length, unnamed: [] };

          /* What a screen reader would end up announcing, near enough.
             Deliberately not the full accname algorithm — no generated content,
             no <legend>, no placeholder fallback, no recursion into referenced
             subtrees — and it is worth being plain about that rather than
             implying this spec implements the specification. It is the set of
             sources this app actually uses, in the order the platform tries
             them, and it resolves aria-labelledby instead of merely noticing the
             attribute: a reference to an id that does not exist, or to an empty
             element, names nothing at all, and an earlier version of this check
             accepted exactly that as a name. */
          function accessibleName(node) {
            const ref = node.getAttribute('aria-labelledby');
            if (ref) {
              const text = ref.split(/\s+/).map(function (id) {
                const target = document.getElementById(id);
                return target ? (target.textContent || '').trim() : '';
              }).filter(Boolean).join(' ').trim();
              if (text) return text;
            }
            const label = (node.getAttribute('aria-label') || '').trim();
            if (label) return label;
            if (node.labels && node.labels.length) {
              const own = Array.prototype.map.call(node.labels, function (l) {
                return (l.textContent || '').trim();
              }).filter(Boolean).join(' ').trim();
              if (own) return own;
            }
            const text = (node.textContent || '').trim();
            if (text) return text;
            // A link around a picture is named by the picture.
            const alt = Array.prototype.map.call(node.querySelectorAll('img[alt]'), function (img) {
              return img.getAttribute('alt').trim();
            }).filter(Boolean).join(' ');
            if (alt) return alt;
            return (node.getAttribute('title') || '').trim();
          }

          // A control nobody can name is a control a screen reader announces as
          // "button". Only visible ones: the pages keep panels in the DOM.
          document.querySelectorAll('button, a[href]').forEach(function (node) {
            if (node.offsetParent === null) return;
            if (!accessibleName(node)) out.unnamed.push((node.tagName + '.' + node.className).slice(0, 40));
          });
          document.querySelectorAll('input, select, textarea').forEach(function (node) {
            if (node.type === 'hidden' || node.offsetParent === null) return;
            if (!accessibleName(node)) out.unnamed.push((node.tagName + '#' + (node.id || node.name)).slice(0, 40));
          });

          // An <img> with no alt attribute at all is announced by its filename;
          // alt="" is the correct way to say "decorative" and passes.
          //
          // Every image, visible or not — unlike the controls above, and on
          // purpose. An image in a panel that has not been shown yet is not
          // exempt from needing alt text; it is the one most likely to be
          // forgotten, because nobody looking at the page can see it is missing.
          // There are none on any page today, so the strictness costs nothing
          // and holds the line for the panel somebody adds later.
          document.querySelectorAll('img').forEach(function (img) {
            if (img.getAttribute('alt') === null) out.unnamed.push('img[no alt] ' + img.src.slice(-24));
          });
          return out;
        });
        if (report.main !== 1 || report.h1 !== 1) {
          structural.push(name + ' has ' + report.main + ' main / ' + report.h1 + ' h1');
        }
        if (!h.pageUrl(name.replace(/\.html$/, '')).test(tab.url())) structural.push(name + ' was read at ' + tab.url().replace(ctx.base, ''));
        report.unnamed.forEach(function (item) { unnamed.push(name + ' → ' + item); });
      }
      structural.push.apply(structural, guest.errors.map(function (error) { return 'signed out: ' + error; }));
    } finally {
      await guest.context.close();
    }

    t.check('every page has exactly one main landmark and one h1',
      structural.length === 0, structural.join('; ') || 'all ' + PAGES.length + ' pages');
    t.check('every visible control and field is named, and every image has alt text',
      unnamed.length === 0, unnamed.slice(0, 4).join('; ') || 'nothing unnamed across ' + PAGES.length + ' pages');

    /* ---- a nav link's name holds what it shows ---- */

    // The Matches link was named by an aria-label, "Matches, 1 unread", which
    // replaced its text, so the name did not hold what the link shows: its
    // label and the badge's number after it (WCAG 2.5.3, Label in Name), and
    // a speech-input user saying what they see did not reach it. axe flagged
    // it on every signed-in page, as label-content-name-mismatch. Read from
    // the browser's own tree, on the bar this viewport shows: the header on a
    // desktop, the tab bar on a phone. The demo account starts with a message
    // unread, so there is a count to hold.
    const navMatches = ctx.viewport.key === 'mobile'
      ? '[data-zc-tabbar] a[href$="matches.html"]'
      : '[data-zc-nav] .nav-links a[href$="matches.html"]';
    const badgeShown = await page.waitForFunction(function (selector) {
      const badge = document.querySelector(selector + ' [data-badge="matches"]');
      return !!badge && badge.textContent.trim() !== '';
    }, navMatches, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
    const navLink = await page.evaluate(function (selector) {
      const link = document.querySelector(selector);
      const badge = link && link.querySelector('[data-badge="matches"]');
      return { ariaLabel: link ? link.getAttribute('aria-label') : null, badge: badge ? badge.textContent.trim() : '' };
    }, navMatches);
    const navNamed = await axDescription(page, navMatches);
    // Chromium puts a space before the comma, the hidden words being a box of
    // their own; a screen reader says the same either way.
    const navName = navNamed ? navNamed.name.replace(/\s+,/g, ',') : '';
    t.check('the Matches link is named by what it shows, its label first and then the unread count its badge draws',
      badgeShown && navLink.ariaLabel === null && navName === 'Matches, ' + navLink.badge + ' unread',
      JSON.stringify({ name: navNamed && navNamed.name, badge: navLink.badge, ariaLabel: navLink.ariaLabel }));

    /* ---- prefers-reduced-motion ---- */

    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    const cardTransition = function () {
      return page.evaluate(function () {
        return getComputedStyle(document.querySelector('#deck-stack .swipe-card')).transitionDuration;
      });
    };
    const moving = await cardTransition();
    t.check('the deck animates by default, so the next check is not vacuous',
      /[1-9]/.test(moving), JSON.stringify(moving));

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const stilled = await cardTransition();
    // Not "0s": the stylesheet uses 0.001ms deliberately, because a genuinely
    // zero duration stops transitionend from firing and the code that waits
    // for it would hang. Anything under a frame is the promise being kept.
    const seconds = parseFloat(stilled) || 0;
    t.check('under prefers-reduced-motion the deck stops animating',
      seconds < 0.016, JSON.stringify(stilled));

    const arbitrary = await page.evaluate(function () {
      const probe = document.createElement('div');
      probe.style.transition = 'opacity 400ms';
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).transitionDuration;
      probe.remove();
      return value;
    });
    t.check('and the reduction is global, not just the one component anybody remembered',
      (parseFloat(arbitrary) || 0) < 0.016, JSON.stringify(arbitrary));
    await page.emulateMedia({ reducedMotion: null });

    /* ---- the modal: trapped, labelled, escapable, and returned ---- */

    await page.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#premium-cta');
    await page.focus('#premium-cta');
    await page.click('#premium-cta');
    await page.waitForSelector('.modal-backdrop .modal-body');

    const opened = await activeElement(page);
    t.check('opening a dialog moves focus into it',
      opened.inModal === true, JSON.stringify(opened.name));

    const dialog = await page.evaluate(function () {
      const node = document.querySelector('.modal-backdrop .modal');
      const labelledBy = node.getAttribute('aria-labelledby');
      const label = labelledBy ? document.getElementById(labelledBy) : null;
      return {
        role: node.getAttribute('role'),
        modal: node.getAttribute('aria-modal'),
        label: label ? (label.textContent || '').trim() : ''
      };
    });
    t.check('the dialog announces itself as a modal dialog with a name',
      dialog.role === 'dialog' && dialog.modal === 'true' && dialog.label.length > 0,
      JSON.stringify(dialog));

    // Tab further than there are controls: a trap that only holds for one
    // cycle is not a trap, and this is the loop that proves it wraps.
    const escapes = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const where = await activeElement(page);
      if (!where.inModal) escapes.push(i + ': ' + where.tag + ' ' + where.name);
    }
    t.check('focus cannot leave the dialog, however long you hold Tab',
      escapes.length === 0, escapes.slice(0, 3).join('; ') || '12 presses, all inside');

    const backwards = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Shift+Tab');
      const where = await activeElement(page);
      if (!where.inModal) backwards.push(i + ': ' + where.tag + ' ' + where.name);
    }
    t.check('and it holds going backwards too, which is the half that gets forgotten',
      backwards.length === 0, backwards.slice(0, 3).join('; ') || '6 presses, all inside');

    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal-backdrop', { state: 'detached' });
    const returned = await activeElement(page);
    t.check('Escape closes it and focus goes back to the control that opened it',
      returned.id === 'premium-cta', JSON.stringify(returned));

    /* ---- the deck, by keyboard alone ---- */

    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');

    // Counting live regions anywhere on the page would pass on the toast host
    // alone, while the deck itself said nothing. This is the deck's own status
    // output, and the check below proves it actually carries the deck's state.
    const status = await page.evaluate(function () {
      const node = document.getElementById('deck-status');
      if (!node) return null;
      return {
        live: node.getAttribute('aria-live'),
        role: node.getAttribute('role'),
        text: (node.textContent || '').trim()
      };
    });
    t.check('the deck has a live status region that says what it is showing',
      !!status && status.role === 'status' && status.live === 'polite' && status.text.length > 0,
      JSON.stringify(status));

    const card = await page.evaluate(function () {
      const node = document.querySelector('#deck-stack .swipe-card');
      return { tabindex: node.getAttribute('tabindex'), label: node.getAttribute('aria-label') || '' };
    });
    t.check('the card is reachable by keyboard and describes who is on it',
      card.tabindex === '0' && /\d/.test(card.label), JSON.stringify(card));

    // The behaviour that makes the deck usable without a pointer: passing a
    // card must not strand you. The card you were on is removed, so focus has
    // to be moved deliberately or it falls to <body>.
    await page.focus('#deck-stack .swipe-card');
    const before = await activeElement(page);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(function (name) {
      const node = document.querySelector('#deck-stack .swipe-card');
      return node && node.getAttribute('aria-label') !== name;
    }, before.name, { timeout: 5000 });
    const after = await activeElement(page);
    t.check('passing a card by keyboard leaves focus on the next one, not on the document',
      after.isBody === false && after.name !== before.name,
      JSON.stringify(before.name) + ' → ' + JSON.stringify(after.name));

    // A region that is live but never written to announces nothing. This is
    // the half that makes the one above worth having: the deck changed under
    // the user with no page load, and the region says so.
    const spoken = await page.evaluate(function () {
      return ((document.getElementById('deck-status') || {}).textContent || '').trim();
    });
    t.check('and the swipe is spoken, so the region is written to and not merely present',
      spoken.length > 0 && spoken !== status.text, JSON.stringify(spoken.slice(0, 60)));

    /* ---- the full explanation is read with the arrow keys ---- */

    // "I" opens "Why this card, in full" and puts the focus in it, and the page
    // is then taller than the screen, so the arrows are how a keyboard reads
    // it. ArrowDown, which the deck does not bind, scrolled. ArrowUp is the
    // deck's super like, and it spent the free plan's one a day on the person
    // being read about. Whether the key was left to the browser is read in the
    // window's own listener, which runs after the deck's: that answer does not
    // depend on how quickly the store would have let a super like through.
    await page.waitForFunction(function () {
      return /likes left today/.test((document.getElementById('usage-hint') || {}).textContent || '');
    }, null, { timeout: 5000 }).catch(function () {});
    await page.focus('#deck-stack .swipe-card');
    const reading = await page.evaluate(function () {
      return document.querySelector('#deck-stack .swipe-card').getAttribute('aria-label');
    });
    await page.keyboard.press('i');
    const panelOpen = await page.waitForSelector('#deck-details:not(.hidden)', { timeout: 5000 })
      .then(function () { return true; }, function () { return false; });
    const hintBefore = await page.textContent('#usage-hint');
    await page.evaluate(function () {
      window.__zcArrowUp = null;
      window.addEventListener('keydown', function (event) {
        if (event.key === 'ArrowUp') window.__zcArrowUp = { prevented: event.defaultPrevented };
      });
    });
    await page.keyboard.press('ArrowUp');
    const readOn = await page.evaluate(function () {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const panel = document.getElementById('deck-details');
      return {
        key: window.__zcArrowUp,
        focusInPanel: !!(panel && panel.contains(document.activeElement)),
        top: card ? card.getAttribute('aria-label') : null,
        hint: (document.getElementById('usage-hint') || {}).textContent || ''
      };
    });
    t.check('ArrowUp inside the full explanation is left to the browser to scroll with, and spends nothing',
      panelOpen && readOn.focusInPanel && !!readOn.key && readOn.key.prevented === false &&
        readOn.top === reading && readOn.hint === hintBefore,
      JSON.stringify({ panelOpen: panelOpen, key: readOn.key, focusInPanel: readOn.focusInPanel }) +
        (readOn.top === reading ? '' : ' top: ' + reading + ' -> ' + readOn.top) +
        (readOn.hint === hintBefore ? '' : ' hint: ' + hintBefore + ' -> ' + readOn.hint));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#deck-details', { state: 'hidden', timeout: 5000 }).catch(function () {});
    await h.closeBurst(page);

    /* ---- a button that its own press disables keeps the keyboard on the deck ---- */

    // Spending the day's last super like disables the Super button, and a
    // disabled button cannot keep the focus: Chromium drops it on <body>, and
    // a screen reader loses its place with it, in the middle of the deck.
    // Somebody who has already liked this account would raise the match
    // overlay, which takes the focus for itself, so this would fail whatever
    // the deck did; the card on top is one of the others first.
    const likers = await page.evaluate(function () {
      return window.ZC.store.getLikesReceived(window.ZC.auth.current.uid).then(function (list) {
        return list.map(function (doc) { return doc.uid; });
      });
    });
    const superFromButton = async function () {
      for (let i = 0; i < 10; i += 1) {
        const onTop = await page.evaluate(function () {
          const node = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return node ? node.dataset.uid : null;
        });
        if (!onTop || likers.indexOf(onTop) === -1) break;
        await h.pressDeckKey(page, 'ArrowLeft', await h.topCardName(page));
      }
      const superFrom = await h.topCardName(page);
      await page.focus('#btn-super');
      // Pressed from the button itself, with the day's super like still there
      // to spend: a button that was disabled already could not be focused,
      // and would leave this to measure wherever the focus happened to be.
      const superReady = await page.evaluate(function () {
        const button = document.getElementById('btn-super');
        return !button.disabled && document.activeElement === button;
      });
      await page.keyboard.press('Enter');
      const superMoved = await page.waitForFunction(function (name) {
        const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
        const on = card && card.querySelector('.swipe-name');
        return !on || on.textContent.trim() !== name;
      }, superFrom, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      const afterSuper = await page.evaluate(function () {
        const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
        const active = document.activeElement;
        return {
          disabled: document.getElementById('btn-super').disabled,
          onTopCard: !!card && active === card,
          active: !active || active === document.body ? 'BODY' : active.tagName + (active.id ? '#' + active.id : ''),
          burst: !!document.querySelector('.match-burst')
        };
      });
      return Object.assign({ pressedFromAnEnabledButton: superReady, deckMoved: superMoved }, afterSuper);
    };
    const spent = await superFromButton();
    t.check('spending the last super like from its button leaves the focus on the next card, not on the document',
      spent.pressedFromAnEnabledButton && spent.deckMoved && spent.disabled && spent.onTopCard && !spent.burst,
      JSON.stringify(spent));
    await h.closeBurst(page);

    // That check sees the focus dropped the way the Chromium running it drops
    // it, and Chromium has done it two ways. Chromium 158 (in Playwright 1.63)
    // leaves the focus on the disabled button until after the next layout,
    // and a deck that paid back only focus already on <body> left it there.
    // On this page Chromium 141 (in Playwright 1.56) has it on <body> within
    // the task that disabled the button, where a deck that paid back only
    // focus still on a disabled button would leave it. So the day's super
    // like is given back and spent again from its button, with the buttons'
    // `disabled` setter taking the focus off a button in the step that
    // disables it, and the older way is checked whichever Chromium runs this.
    await page.evaluate(function () {
      const uid = window.ZC.auth.current.uid;
      const store = window.ZC.store;
      return store.getUsage(uid).then(function (usage) {
        return store.updateUser(uid, {
          usage: { date: usage.date, likes: usage.likes, superLikes: 0, rewinds: usage.rewinds }
        });
      });
    });
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    await page.waitForFunction(function () {
      return /likes left today/.test((document.getElementById('usage-hint') || {}).textContent || '');
    }, null, { timeout: 5000 }).catch(function () {});
    await page.evaluate(function () {
      const native = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
      const seen = { native: native, droppedAtOnce: 0 };
      window.__zcDisabling = seen;
      Object.defineProperty(HTMLButtonElement.prototype, 'disabled', {
        configurable: true,
        enumerable: native.enumerable,
        get: native.get,
        set: function (value) {
          const had = document.activeElement === this;
          native.set.call(this, value);
          if (!had || !value) return;
          if (document.activeElement === this) this.blur();
          if (document.activeElement === document.body) seen.droppedAtOnce += 1;
        }
      });
    });
    const spentAgain = await superFromButton();
    const droppedAtOnce = await page.evaluate(function () {
      const seen = window.__zcDisabling;
      Object.defineProperty(HTMLButtonElement.prototype, 'disabled', seen.native);
      delete window.__zcDisabling;
      return seen.droppedAtOnce;
    });
    t.check('and so it does where the focus is dropped on <body> the moment the button is disabled',
      droppedAtOnce > 0 && spentAgain.pressedFromAnEnabledButton && spentAgain.deckMoved &&
        spentAgain.disabled && spentAgain.onTopCard && !spentAgain.burst,
      JSON.stringify(Object.assign({ droppedOnBodyAtOnce: droppedAtOnce }, spentAgain)));
    await h.closeBurst(page);

    // The same pay-back serves three more presses that disable the button
    // pressed: the day's last like from Like, a rewind that empties the
    // history from Rewind, and a pass on the last card from Pass, which
    // leaves no card for the focus to go to, only the empty deck's own
    // controls. Each lost the focus under the old guard the same way. In a
    // session of its own, because they spend this page's likes, change its
    // plan and pass every card in its deck; and the focus is read two frames
    // after the deck has moved, by which time Chromium has dropped a focus
    // nobody paid back.
    const own = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = own.page;
      await h.signIn(p, ctx.base);
      const mine = await p.evaluate(function () { return window.ZC.auth.current.uid; });
      const onTopUid = function () {
        return p.evaluate(function () {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return card ? card.dataset.uid : '';
        });
      };
      /**
       * Press a deck button from the keyboard, the press disabling that same
       * button, and say where the focus is once the card on top has changed
       * (or gone) and two frames have passed.
       * @param {string} selector the button
       * @returns {Promise<Object>} what was pressed and where the focus is
       */
      const pressDisabling = async function (selector) {
        const before = await onTopUid();
        await p.focus(selector);
        const ready = await p.evaluate(function (sel) {
          const button = document.querySelector(sel);
          return !button.disabled && document.activeElement === button;
        }, selector);
        await p.keyboard.press('Enter');
        const moved = await p.waitForFunction(function (uid) {
          const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
          return (card ? card.dataset.uid : '') !== uid;
        }, before, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
        await p.evaluate(function () {
          return new Promise(function (resolve) {
            requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(); }); });
          });
        });
        return Object.assign({ pressedFromAnEnabledButton: ready, deckMoved: moved, left: before }, await p.evaluate(function (sel) {
          const stack = document.getElementById('deck-stack');
          const card = stack.querySelector('.swipe-card:not([data-exiting])');
          const active = document.activeElement;
          return {
            disabled: document.querySelector(sel).disabled,
            onTop: card ? card.dataset.uid : '',
            onTopCard: !!card && active === card,
            inDeck: !!active && active !== document.body && stack.contains(active) && !active.disabled,
            active: !active || active === document.body ? 'BODY' : active.tagName + (active.id ? '#' + active.id : '') +
              (active.textContent ? ' "' + active.textContent.trim().slice(0, 30) + '"' : ''),
            burst: !!document.querySelector('.match-burst')
          };
        }, selector));
      };
      const reload = async function (hint) {
        await p.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#deck-stack .swipe-card');
        await p.waitForFunction(function (want) {
          return new RegExp(want).test((document.getElementById('usage-hint') || {}).textContent || '');
        }, hint, { timeout: 5000 }).catch(function () {});
      };

      // The day's last like. Liking someone who has already liked this
      // account raises the match overlay, which takes the focus for itself,
      // so the card on top is one of the others first.
      await p.evaluate(function (uid) {
        const store = window.ZC.store;
        return Promise.all([store.canSpend(uid, 'likes'), store.getUsage(uid)]).then(function (got) {
          const usage = got[1];
          return store.updateUser(uid, {
            usage: { date: usage.date, likes: got[0].limit - 1, superLikes: usage.superLikes, rewinds: usage.rewinds }
          });
        });
      }, mine);
      await reload('^1 of \\d+ likes left today');
      const likers = await p.evaluate(function (uid) {
        return window.ZC.store.getLikesReceived(uid).then(function (list) {
          return list.map(function (doc) { return doc.uid; });
        });
      }, mine);
      for (let i = 0; i < 10 && likers.indexOf(await onTopUid()) !== -1; i += 1) {
        await h.pressDeckKey(p, 'ArrowLeft', await h.topCardName(p));
      }
      const lastLike = await pressDisabling('#btn-like');
      t.check('spending the day\'s last like from its button leaves the focus on the next card, not on the document',
        lastLike.pressedFromAnEnabledButton && lastLike.deckMoved && lastLike.disabled && lastLike.onTopCard && !lastLike.burst,
        JSON.stringify(lastLike));
      await h.closeBurst(p);

      // A rewind that empties the history: one pass, then Rewind, on the
      // plan whose rewinds go through.
      await p.evaluate(function (uid) {
        return window.ZC.store.updateUser(uid, { plan: 'premium', planSince: new Date().toISOString() });
      }, mine);
      await reload('· Premium$');
      const passed = await onTopUid();
      await h.pressDeckKey(p, 'ArrowLeft', await h.topCardName(p));
      const rewound = await pressDisabling('#btn-rewind');
      t.check('and so does a rewind that empties the history, from the Rewind button, onto the card it brings back',
        rewound.pressedFromAnEnabledButton && rewound.deckMoved && rewound.disabled && rewound.onTopCard &&
          rewound.onTop === passed,
        JSON.stringify(Object.assign({ passed: passed }, rewound)));

      // A pass on the last card. Every other profile the store would deal
      // this account is passed in the store first, so the deck loads with
      // the card it shows on top and nothing behind it.
      const keep = await onTopUid();
      await p.evaluate(function (args) {
        const store = window.ZC.store;
        return store.listCandidates(args.uid, { limit: 200 }).then(function (list) {
          return list.reduce(function (chain, doc) {
            if (doc.uid === args.keep) return chain;
            return chain.then(function () { return store.recordSwipe(args.uid, doc.uid, 'pass'); });
          }, Promise.resolve());
        });
      }, { uid: mine, keep: keep });
      await reload('· Premium$');
      const alone = await p.evaluate(function () {
        return document.querySelectorAll('#deck-stack .swipe-card').length;
      });
      const lastPass = await pressDisabling('#btn-pass');
      t.check('and so does a pass on the last card, from the Pass button, onto the empty deck\'s own controls',
        alone === 1 && lastPass.left === keep && lastPass.pressedFromAnEnabledButton && lastPass.deckMoved &&
          lastPass.disabled && lastPass.onTop === '' && lastPass.inDeck,
        JSON.stringify(Object.assign({ cardsBefore: alone }, lastPass)));
      t.check('and the session that pressed them logs no errors', own.errors.length === 0,
        own.errors.slice(0, 3).join(' | '));
    } finally {
      await own.context.close();
    }

    // Retry rebuilds the deck from nothing, and on the way it shows a skeleton
    // with no control in it: the button that had the focus is gone, and the
    // render that brought the cards back did not know anybody had been there.
    // The deck's first read is made to fail once, from before the page script
    // runs and only when the address asks for it, so nothing else here sees it.
    await page.addInitScript(function () {
      if (!/[?&]zcdeckfail=1(&|$)/.test(window.location.search)) return;
      // Once auth.js, the last shared script before app.js, has run: ZC.store,
      // ZC.matching and ZC.auth exist, and neither app.js nor the page's own
      // script has started anything. A script's load event comes straight after
      // it runs, as a tag in the HTML or added by loader.js. DOMContentLoaded no
      // longer waits for the page's scripts (docs/ARCHITECTURE.md §2).
      document.addEventListener('load', function shared(event) {
        if (!event.target || !/\/js\/auth\.js$/.test(event.target.src || '')) return;
        document.removeEventListener('load', shared, true);
        const store = window.ZC && window.ZC.store;
        if (!store) return;
        const real = store.listCandidates;
        let failed = false;
        store.listCandidates = function () {
          if (failed) return real.apply(store, arguments);
          failed = true;
          return Promise.reject(new Error('e2e: the first deck read is made to fail'));
        };
      }, true);
    });
    ctx.session.expectConsoleError(/The deck failed to load/);
    await page.goto(ctx.base + '/dashboard.html?zcdeckfail=1', { waitUntil: 'domcontentloaded' });
    const retry = page.locator('#deck-stack button', { hasText: 'Retry' });
    const failedFirst = await retry.waitFor({ timeout: 5000 }).then(function () { return true; }, function () { return false; });
    if (failedFirst) {
      await retry.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#deck-stack .swipe-card', { timeout: 5000 }).catch(function () {});
    }
    ctx.session.expectConsoleError(null);
    const afterRetry = await page.evaluate(function () {
      const card = document.querySelector('#deck-stack .swipe-card:not([data-exiting])');
      const active = document.activeElement;
      return {
        card: !!card,
        onTopCard: !!card && active === card,
        active: !active || active === document.body ? 'BODY' : active.tagName + (active.id ? '#' + active.id : '')
      };
    });
    t.check('Retry, pressed from the keyboard, leaves the focus on the deck it brought back',
      failedFirst && afterRetry.onTopCard, JSON.stringify(Object.assign({ errorStateShown: failedFirst }, afterRetry)));

    /* ---- a button disabled while its work is out gives the focus back ---- */

    // ZC.ui.setBusy disables the button pressed for as long as the work it
    // started is out, and a disabled button cannot keep the focus: Chromium
    // 158 drops it on <body> after the next layout. In firebase mode, where
    // that work waits on the network, Settings' Save account and Save
    // preferences, the profile's Save changes and the sign-in page's Send
    // reset link each ended with the button enabled again and the focus on
    // <body>. A demo save settles before any layout, so here the call each
    // button waits on is held, the way the network holds it, until two frames
    // have passed with the focus dropped, and the check says so if it was not.
    // Then the call is let go, and two frames after the button has come out of
    // its busy state the focus has to be back on it.
    const twoFrames = function () {
      return new Promise(function (resolve) {
        requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(); }); });
      });
    };
    /**
     * Press a button from the keyboard with the call its work waits on held,
     * and say where the focus is while the call is held and after it.
     * @param {Object} tab Playwright page with the button on it
     * @param {string} selector the button
     * @param {string} call what the work waits on, under window.ZC:
     *   'store.updateUser' or 'auth.resetPassword'
     * @param {Object} [opts]
     * @param {string} [opts.moveTo] a field to put the focus in while the call
     *   is held, once it has been dropped
     * @param {boolean} [opts.dropAtOnce] have the buttons' `disabled` setter
     *   take the focus off a button in the step that disables it
     * @param {boolean} [opts.scrollAway] scroll the page to the top while the
     *   call is held, once the focus has been dropped, and say where the page
     *   is after it
     * @param {number} [opts.holdEnter] hold Enter down instead of pressing it,
     *   and send this many repeats while the call is held and as many again
     *   once the button is out of its busy state, then say how many calls the
     *   button made and how many repeats the page saw
     * @returns {Promise<Object>} what was pressed and held, and where the focus is
     */
    const pressHeld = async function (tab, selector, call, opts) {
      const options = opts || {};
      await tab.evaluate(function (setup) {
        const owner = window.ZC[setup.call.split('.')[0]];
        const key = setup.call.split('.')[1];
        const real = owner[key];
        const gate = new Promise(function (resolve) { window.__e2eReleaseCall = resolve; });
        // Every call counted when the repeats are, the held one included.
        const after = !setup.count ? real : function () {
          window.__e2eCalls += 1;
          return real.apply(owner, arguments);
        };
        window.__e2eCalls = 0;
        window.__e2eCallHeld = false;
        window.__e2eUnholdCall = function () { owner[key] = after; };
        window.__e2eRestoreCall = function () { owner[key] = real; };
        owner[key] = function () {
          const args = arguments;
          owner[key] = after;
          window.__e2eCalls += 1;
          window.__e2eCallHeld = true;
          return gate.then(function () { return real.apply(owner, args); });
        };
        if (setup.count) {
          window.__e2eRepeats = 0;
          if (!window.__e2eRepeatsWatched) {
            window.__e2eRepeatsWatched = true;
            window.addEventListener('keydown', function (event) { if (event.repeat) window.__e2eRepeats += 1; }, true);
          }
        }
        if (!setup.dropAtOnce) return;
        const native = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
        const seen = { native: native, droppedAtOnce: 0 };
        window.__zcDisabling = seen;
        Object.defineProperty(HTMLButtonElement.prototype, 'disabled', {
          configurable: true,
          enumerable: native.enumerable,
          get: native.get,
          set: function (value) {
            const had = document.activeElement === this;
            native.set.call(this, value);
            if (!had || !value) return;
            if (document.activeElement === this) this.blur();
            if (document.activeElement === document.body) seen.droppedAtOnce += 1;
          }
        });
      }, { call: call, dropAtOnce: !!options.dropAtOnce, count: !!options.holdEnter });
      await tab.focus(selector);
      // Pressed from the button itself, enabled: a button that was disabled
      // already could not be focused, and would leave this to measure
      // wherever the focus happened to be.
      const ready = await tab.evaluate(function (sel) {
        const button = document.querySelector(sel);
        return !button.disabled && document.activeElement === button;
      }, selector);
      if (options.holdEnter) await tab.keyboard.down('Enter');
      else await tab.keyboard.press('Enter');
      const called = await tab.waitForFunction(function () { return window.__e2eCallHeld === true; }, null, { timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      await tab.evaluate(twoFrames);
      const held = await tab.evaluate(function (sel) {
        const button = document.querySelector(sel);
        const active = document.activeElement;
        const seen = window.__zcDisabling;
        if (seen) {
          Object.defineProperty(HTMLButtonElement.prototype, 'disabled', seen.native);
          delete window.__zcDisabling;
        }
        return {
          busy: button.disabled && button.hasAttribute('aria-busy'),
          dropped: !active || active === document.body,
          droppedAtOnce: seen ? seen.droppedAtOnce : 0
        };
      }, selector);
      if (options.moveTo) await tab.focus(options.moveTo);
      // Scrolled the way the wheel, a finger or the Home key scrolls a page
      // whose focus is on <body>: here to the top, with the button out of view.
      const scrolled = options.scrollAway ? await tab.evaluate(function (sel) {
        window.scrollTo(0, 0);
        const box = document.querySelector(sel).getBoundingClientRect();
        return { y: Math.round(window.scrollY), buttonInView: box.bottom > 0 && box.top < window.innerHeight };
      }, selector) : null;
      // A held key's repeats go where the focus is, which is <body> while the
      // call is held.
      for (let i = 0; i < (options.holdEnter || 0); i += 1) await tab.keyboard.down('Enter');
      await tab.evaluate(function () {
        window.__e2eUnholdCall();
        window.__e2eReleaseCall();
      });
      const settled = await tab.waitForFunction(function (sel) {
        return !document.querySelector(sel).hasAttribute('aria-busy');
      }, selector, { timeout: 5000 }).then(function () { return true; }, function () { return false; });
      await tab.evaluate(twoFrames);
      const got = {
        pressedFromAnEnabledButton: ready,
        heldWhileBusy: called && held.busy,
        droppedWhileHeld: held.dropped,
        settled: settled
      };
      if (options.holdEnter) {
        // And once the button has the focus back, to the button, as many
        // again; then the key comes up, and anything they pressed is let
        // settle before the calls are counted.
        for (let i = 0; i < options.holdEnter; i += 1) await tab.keyboard.down('Enter');
        await tab.keyboard.up('Enter');
        await tab.evaluate(twoFrames);
        await tab.waitForFunction(function (sel) {
          return !document.querySelector(sel).hasAttribute('aria-busy');
        }, selector, { timeout: 5000 }).catch(function () {});
        await tab.evaluate(twoFrames);
        Object.assign(got, await tab.evaluate(function () {
          window.__e2eRestoreCall();
          return { calls: window.__e2eCalls, repeatsSeen: window.__e2eRepeats };
        }));
      }
      if (options.dropAtOnce) got.droppedOnBodyAtOnce = held.droppedAtOnce;
      if (scrolled) {
        got.scrolledTo = scrolled.y;
        got.buttonInViewThere = scrolled.buttonInView;
      }
      return Object.assign(got, await tab.evaluate(function (args) {
        const button = document.querySelector(args.selector);
        const active = document.activeElement;
        const where = {
          backOnTheButton: active === button && !button.disabled,
          onTheFieldMovedTo: !!args.moveTo && active === document.querySelector(args.moveTo),
          active: !active || active === document.body ? 'BODY' : active.tagName + (active.id ? '#' + active.id : '')
        };
        if (args.scrollAway) where.scrollYAfter = Math.round(window.scrollY);
        return where;
      }, { selector: selector, moveTo: options.moveTo || '', scrollAway: !!options.scrollAway }));
    };
    const focusPaidBack = function (got) {
      return got.pressedFromAnEnabledButton && got.heldWhileBusy && got.droppedWhileHeld && got.settled && got.backOnTheButton;
    };
    const unheld = function (got) {
      return got.heldWhileBusy && got.droppedWhileHeld ? '' : 'the call was not held with the focus dropped, so this tested nothing — ';
    };

    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function () { return document.getElementById('input-name').value !== ''; });
    const saveAccount = await pressHeld(page, '#save-account', 'store.updateUser');
    t.check('Save account in Settings, pressed from the keyboard, leaves the focus on its button once the save is done',
      focusPaidBack(saveAccount), unheld(saveAccount) + JSON.stringify(saveAccount));
    const savePreferences = await pressHeld(page, '#save-discovery', 'store.updateUser');
    t.check('and so does Save preferences',
      focusPaidBack(savePreferences), unheld(savePreferences) + JSON.stringify(savePreferences));
    await page.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#profile-main:not(.hidden)');
    const saveProfile = await pressHeld(page, '#save-btn', 'store.updateUser');
    t.check('and so does Save changes on the profile',
      focusPaidBack(saveProfile), unheld(saveProfile) + JSON.stringify(saveProfile));

    // The sign-in page sends a signed-in session on, so Send reset link is
    // pressed in a session of its own, signed out. Demo mode answers that it
    // cannot send email, and the button's busy state is the same either way.
    const signedOut = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = signedOut.page;
      await p.goto(ctx.base + '/auth.html', { waitUntil: 'domcontentloaded' });
      await h.formReady(p, '#auth-form');
      await p.click('#forgot-btn');
      await p.waitForSelector('#reset-form:not(.hidden)');
      await p.fill('#input-reset-email', 'reset@example.com');
      const sendReset = await pressHeld(p, '#reset-submit', 'auth.resetPassword');
      t.check('and so does Send reset link on the sign-in page, in a session that logs no errors',
        focusPaidBack(sendReset) && signedOut.errors.length === 0,
        unheld(sendReset) + JSON.stringify(Object.assign({ errors: signedOut.errors.slice(0, 3) }, sendReset)));
    } finally {
      await signedOut.context.close();
    }

    // Those see the focus dropped the way the Chromium running them drops it:
    // Chromium 158 (in Playwright 1.63) after the next layout. Chromium 141
    // (in Playwright 1.56) has it on <body> within the task that disables the
    // button, which is why setBusy reads it before disabling. So Save changes
    // is pressed once more with the buttons' `disabled` setter taking the
    // focus off a button in the step that disables it, and the older way is
    // checked whichever Chromium runs this.
    const atOnce = await pressHeld(page, '#save-btn', 'store.updateUser', { dropAtOnce: true });
    t.check('and so it does where the focus is dropped on <body> the moment the button is disabled',
      atOnce.droppedOnBodyAtOnce > 0 && focusPaidBack(atOnce), unheld(atOnce) + JSON.stringify(atOnce));

    // The focus is given back only from <body>, where Chromium drops it. A
    // person who has moved on while the save is out, here back up into the
    // profile's name box, is left where they moved to: given back from
    // anywhere, the focus was taken out of the box they had gone to.
    const movedOn = await pressHeld(page, '#save-btn', 'store.updateUser', { moveTo: '#input-name' });
    t.check('but focus moved on while the save is out is left where it was moved, not taken back onto the button',
      movedOn.pressedFromAnEnabledButton && movedOn.heldWhileBusy && movedOn.droppedWhileHeld && movedOn.settled &&
        movedOn.onTheFieldMovedTo,
      unheld(movedOn) + JSON.stringify(movedOn));

    // And it is given back without moving the page, which is left where the
    // person put it, as it is when the focus never leaves. focus() scrolls
    // what it focuses into view, so a page scrolled while the save was out,
    // with the wheel, a finger or the Home key, was pulled back to the button
    // when the save landed: against the emulator, Settings scrolled down with
    // the wheel while Save preferences was out went back to the button, to
    // 971px on a desktop and 1238px on a phone, and in demo mode with the
    // save held, scrolled to the top, it went back down the same way. So Save
    // changes is pressed once more and the page scrolled to the top while the
    // save is out, where the button is out of view, which the check says if
    // it is not. Under reduced motion, so the helper's own scrolls, the focus
    // it puts on the button and the scroll to the top, land at once and are
    // read without waiting for html's smooth scrolling to end; without it the
    // page is read mid-glide and this check fails on the fixed code too.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const scrolledAway = await pressHeld(page, '#save-btn', 'store.updateUser', { scrollAway: true });
    await page.emulateMedia({ reducedMotion: null });
    t.check('and a page scrolled away while the save is out is left where it was scrolled when the focus is given back',
      focusPaidBack(scrolledAway) && scrolledAway.buttonInViewThere === false &&
        scrolledAway.scrollYAfter === scrolledAway.scrolledTo,
      unheld(scrolledAway) + (scrolledAway.buttonInViewThere ? 'the button was still in view where the page was scrolled to, so this tested nothing — ' : '') +
        'scrolled to y ' + scrolledAway.scrolledTo + ' while the save was out, at y ' + scrolledAway.scrollYAfter +
        ' once it was done, the focus on ' + scrolledAway.active + ' — ' + JSON.stringify(scrolledAway));

    // And a held Enter presses the button once. Holding a key makes the
    // operating system send its keydown again, many times a second, with
    // `repeat` set, and Chromium clicks a focused button again on every
    // repeated Enter, so the focus given back took the repeats too: against
    // the emulator, Enter held for two seconds on Send reset link sent 43
    // reset emails on a desktop and 42 on a phone, where the focus left on
    // <body> had let the repeats press nothing. So Enter is held on Save
    // account, a button with no guard of its own, with its save held: five
    // repeats while the save is held, which go to <body>, then five once the
    // focus is back on the button. The repeats the page saw are counted, so a
    // Playwright that stopped sending them could not pass this by sending
    // none.
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function () { return document.getElementById('input-name').value !== ''; });
    const heldDown = await pressHeld(page, '#save-account', 'store.updateUser', { holdEnter: 5 });
    t.check('and Enter held on Save account saves once, its repeats pressing nothing when the focus is back on it',
      focusPaidBack(heldDown) && heldDown.calls === 1 && heldDown.repeatsSeen === 10,
      unheld(heldDown) + 'saves ' + heldDown.calls + ' for ' + heldDown.repeatsSeen + ' repeats, the focus on ' +
        heldDown.active + ' — ' + JSON.stringify(heldDown));

    /* ---- a control its own press removes or disables hands the focus on ---- */

    // Five presses take away the very control that has the focus. Remove
    // photo redraws every slot; the sixth photo disables the link box and Add
    // photo; confirming Discard gives the focus back to Discard just before the
    // repaint disables it; retracting a report repaints the list without its
    // row; and a plan's switch becomes "Your current plan", which is disabled.
    // Nothing put the focus anywhere else, so Chromium dropped it on <body>
    // and a screen reader was moved to the document. Each is pressed from the
    // keyboard here, in a session of its own because they change its photos,
    // reports and plan, and the focus is read two frames after the press has
    // settled, by which time Chromium has dropped a focus nobody handed on.
    const handed = await h.openSession(page.context().browser(), ctx.viewport);
    try {
      const p = handed.page;
      await h.signIn(p, ctx.base);
      const focusOn = function () {
        return p.evaluate(function () {
          const node = document.activeElement;
          if (!node || node === document.body) return 'BODY';
          return node.tagName + (node.id ? '#' + node.id : '') + ' "' +
            (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 40) + '"' +
            (node.disabled ? ' [disabled]' : '');
        });
      };
      // Where the focus is as a screen reader is told it: the focused
      // element's role and name in the browser's own accessibility tree, read
      // over CDP. Only an element with an id is read; anything else is named
      // by its tag.
      const focusInTree = async function () {
        const id = await p.evaluate(function () {
          const node = document.activeElement;
          if (!node || node === document.body) return 'BODY';
          return node.id ? '#' + node.id : node.tagName;
        });
        if (id.charAt(0) !== '#') return id;
        const role = await axChildRoles(p, id);
        const named = await axDescription(p, id);
        return id + ' ' + (role ? role.role : '?') + ' "' + (named ? named.name : '') + '"';
      };
      // Enter on whatever has the focus, then the focus once `done` holds in
      // the page and two frames have passed. A press that never settles is
      // said in the result, rather than stopping the spec.
      const enterUntil = async function (done, arg) {
        await p.keyboard.press('Enter');
        const settled = await p.waitForFunction(done, arg === undefined ? null : arg, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        await p.evaluate(twoFrames);
        return (settled ? '' : 'never settled, ') + await focusOn();
      };
      const photosAre = function (n) {
        return document.querySelectorAll('#photo-grid .photo-remove').length === n;
      };
      const addPhotos = async function (from, to) {
        for (let i = from; i <= to; i += 1) {
          await p.fill('#input-photo', 'https://example.com/handed-' + i + '.jpg');
          await p.press('#input-photo', 'Enter');
        }
        await p.waitForFunction(photosAre, to);
      };
      const removeButton = function (n) { return '#photo-grid .photo-remove[aria-label="Remove photo ' + n + '"]'; };
      const openProfile = async function () {
        await p.goto(ctx.base + '/profile.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#profile-main:not(.hidden)');
      };
      // Discard with an edit to discard, the confirmation answered from the
      // keyboard: it opens on Cancel, and Tab moves to Discard.
      const openDiscard = async function () {
        await p.focus('#input-bio');
        await p.keyboard.type(' Typed to be discarded.');
        await p.focus('#discard-btn');
        await p.keyboard.press('Enter');
        await p.waitForSelector('.modal-backdrop .modal-foot');
        await p.keyboard.press('Tab');
        return focusOn();
      };
      const noDialog = function () { return !document.querySelector('.modal-backdrop'); };

      await openProfile();
      // Photo 2 of three, then the second of the two left, which is now the
      // last, then the only one.
      await addPhotos(1, 3);
      await p.focus(removeButton(2));
      const fromMiddle = await enterUntil(photosAre, 2);
      await p.focus(removeButton(2));
      const fromLast = await enterUntil(photosAre, 1);
      await p.focus(removeButton(1));
      const fromOnly = await enterUntil(photosAre, 0);
      t.check('Remove photo, pressed from the keyboard, leaves the focus on the photo that took its place, on the one before when it was the last, and on Add photo when none are left',
        fromMiddle === 'BUTTON "Remove photo 2"' && fromLast === 'BUTTON "Remove photo 1"' &&
          fromOnly === 'BUTTON#btn-add-photo "Add photo"',
        JSON.stringify({ secondOfThree: fromMiddle, lastOfTwo: fromLast, only: fromOnly }));

      // The sixth photo, added once with Enter in the box and once with Add
      // photo, each of which it disables.
      await addPhotos(1, 5);
      await p.fill('#input-photo', 'https://example.com/handed-6.jpg');
      await p.focus('#input-photo');
      const sixthFromBox = await enterUntil(photosAre, 6);
      await p.focus(removeButton(6));
      await enterUntil(photosAre, 5);
      await p.fill('#input-photo', 'https://example.com/handed-7.jpg');
      await p.focus('#btn-add-photo');
      const sixthFromButton = await enterUntil(photosAre, 6);
      t.check('adding the sixth photo, which disables the link box and Add photo, leaves the focus on that photo\'s Remove button, from the box or from Add photo',
        sixthFromBox === 'BUTTON "Remove photo 6"' && sixthFromButton === 'BUTTON "Remove photo 6"',
        JSON.stringify({ fromTheBox: sixthFromBox, fromAddPhoto: sixthFromButton }));

      // Discard takes the six unsaved photos away with the edit.
      const confirming = await openDiscard();
      const discarded = await enterUntil(noDialog);
      const afterDiscard = await p.evaluate(function () {
        return { discardOff: document.getElementById('discard-btn').disabled, photos: document.querySelectorAll('#photo-grid .photo-remove').length };
      });
      t.check('Discard changes, confirmed from the keyboard, leaves the focus on Save changes, not on the document',
        confirming === 'BUTTON "Discard"' && afterDiscard.discardOff && discarded === 'BUTTON#save-btn "Save changes"',
        JSON.stringify(Object.assign({ confirmedFrom: confirming, focus: discarded }, afterDiscard)));

      // Two reports, so the first retraction leaves a row behind.
      const fileTwoReports = function () {
        return p.evaluate(function () {
          const store = window.ZC.store;
          const me = window.ZC.auth.current.uid;
          const others = window.ZC.SEED_PROFILES.map(function (doc) { return doc.uid; })
            .filter(function (uid) { return uid !== me; });
          return store.reportUser(me, others[0], 'other', '').then(function () {
            return store.reportUser(me, others[1], 'other', '');
          });
        });
      };
      const rowsAre = function (n) { return document.querySelectorAll('#reports-list li').length === n; };
      const openRetract = async function () {
        await p.locator('#reports-list li button').first().focus();
        await p.keyboard.press('Enter');
        await p.waitForSelector('.modal-backdrop .modal-foot');
        await p.keyboard.press('Tab');
      };
      await fileTwoReports();
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(rowsAre, 2);
      await openRetract();
      const oneLeft = await enterUntil(rowsAre, 1);
      await openRetract();
      const noneLeft = await enterUntil(rowsAre, 0);
      t.check('retracting a report from the keyboard leaves the focus on the Retract button of the report now in its row, and on the panel\'s heading once none are left',
        oneLeft === 'BUTTON "Retract"' && noneLeft === 'H2#reports-heading "Your reports"',
        JSON.stringify({ oneLeft: oneLeft, noneLeft: noneLeft }));

      // Either plan's switch. The upgrade's confirmation opens on its switch,
      // the downgrade's on Cancel. Under reduced motion, so a scroll lands at
      // once and is read without waiting for html's smooth scrolling to end.
      await p.emulateMedia({ reducedMotion: 'reduce' });
      const openPlans = async function (cta) {
        await p.goto(ctx.base + '/subscription.html', { waitUntil: 'domcontentloaded' });
        await p.waitForSelector(cta + ':not([disabled])');
        await p.waitForFunction(function () {
          return !/Loading/.test(document.getElementById('plan-summary').textContent);
        });
      };
      const currentPlan = function (cta) {
        return document.getElementById(cta).textContent.trim() === 'Your current plan';
      };
      await openPlans('#premium-cta');
      await p.focus('#premium-cta');
      const yBefore = await p.evaluate(function () { return window.scrollY; });
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      const upgraded = await enterUntil(currentPlan, 'premium-cta');
      // Where that leaves the button and the page. On a phone the plans are
      // stacked and Switch back to Free is above the one pressed; on a desktop
      // they are side by side and it is in view already.
      const shown = await p.evaluate(function (y) {
        const box = document.activeElement.getBoundingClientRect();
        const style = getComputedStyle(document.documentElement);
        const top = parseFloat(style.scrollPaddingTop) || 0;
        const bottom = window.innerHeight - (parseFloat(style.scrollPaddingBottom) || 0);
        return {
          moved: Math.round(window.scrollY - y),
          inView: box.top >= top - 1 && box.bottom <= bottom + 1,
          atAnEdge: Math.abs(box.top - top) <= 2 || Math.abs(box.bottom - bottom) <= 2,
          top: Math.round(box.top),
          clearOfHeaderFrom: Math.round(top)
        };
      }, yBefore);
      await p.focus('#free-cta');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      await p.keyboard.press('Tab');
      const downgraded = await enterUntil(currentPlan, 'free-cta');
      t.check('switching plans from the keyboard leaves the focus on the other plan\'s button, either way, not on the document',
        upgraded === 'BUTTON#free-cta "Switch back to Free"' &&
          downgraded === 'BUTTON#premium-cta "Switch to Premium (no payment)"',
        JSON.stringify({ toPremium: upgraded, backToFree: downgraded }));
      // focus() centres what it focuses, which on a phone pulled the page 406px
      // up to Switch back to Free. Moved only as far as showing it takes, the
      // button is left at the edge of the page it came in from, clear of the
      // header; where it was in view already, the page does not move at all.
      t.check('and the page moves only as far as it takes to show that button, rather than centring it',
        upgraded === 'BUTTON#free-cta "Switch back to Free"' && shown.inView && (shown.moved === 0 || shown.atAnEdge),
        JSON.stringify(shown));

      // And a held Enter presses none of the controls the focus is handed to.
      // Holding a key makes the operating system send its keydown again, many
      // times a second, with `repeat` set, and Chromium clicks a focused button
      // again on every repeat; Playwright's keyboard.down on a key already down
      // sends exactly that. So the first press is let settle, as the operating
      // system waits before it repeats, and then five repeats follow it. The
      // repeats the page saw are counted, so that a Playwright that stopped
      // sending them could not pass this by sending nothing, and so are the
      // confirmations they open. Handed on with nothing to stop the repeats,
      // a held Enter on Remove photo removed every photo, and Discard
      // confirmed with one saved the profile once for every repeat.
      const holdEnter = async function (done, arg) {
        await p.evaluate(function () {
          window.__zcRepeats = 0;
          window.__zcOpened = 0;
          if (window.__zcHeldWatched) return;
          window.__zcHeldWatched = true;
          window.addEventListener('keydown', function (event) { if (event.repeat) window.__zcRepeats += 1; }, true);
          new MutationObserver(function (records) {
            records.forEach(function (record) {
              Array.prototype.forEach.call(record.addedNodes, function (node) {
                if (node.classList && node.classList.contains('modal-backdrop')) window.__zcOpened += 1;
              });
            });
          }).observe(document.body, { childList: true });
        });
        await p.keyboard.down('Enter');
        const settled = await p.waitForFunction(done, arg === undefined ? null : arg, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        await p.evaluate(twoFrames);
        await p.evaluate(function () { window.__zcOpened = 0; });
        for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter');
        await p.keyboard.up('Enter');
        await p.evaluate(twoFrames);
        return Object.assign({ settled: settled }, await p.evaluate(function () {
          return { repeats: window.__zcRepeats, opened: window.__zcOpened };
        }));
      };
      const held = {};
      await openProfile();
      await p.evaluate(function () {
        const store = window.ZC.store;
        const real = store.updateUser;
        window.__zcSaves = 0;
        store.updateUser = function () {
          window.__zcSaves += 1;
          return real.apply(store, arguments);
        };
      });
      await addPhotos(1, 2);
      await p.focus(removeButton(1));
      held.removeOfTwo = await holdEnter(photosAre, 1);
      held.removeOfTwo.photos = await p.evaluate(function () { return document.querySelectorAll('#photo-grid .photo-remove').length; });
      // Repeats that took the other photo too leave none for the next hold.
      if (held.removeOfTwo.photos === 0) await addPhotos(1, 1);
      await p.focus(removeButton(1));
      held.removeOnly = await holdEnter(photosAre, 0);
      held.removeOnly.photoError = await p.evaluate(function () { return document.getElementById('error-photo').textContent.trim(); });
      await openDiscard();
      held.discard = await holdEnter(noDialog);
      held.discard.saves = await p.evaluate(function () { return window.__zcSaves; });
      await fileTwoReports();
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(rowsAre, 2);
      await openRetract();
      held.retract = await holdEnter(rowsAre, 1);
      held.retract.rows = await p.evaluate(function () { return document.querySelectorAll('#reports-list li').length; });
      await p.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'premium', planSince: new Date().toISOString() });
      });
      await openPlans('#free-cta');
      await p.focus('#free-cta');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      await p.keyboard.press('Tab');
      held.backToFree = await holdEnter(currentPlan, 'free-cta');
      held.backToFree.plan = await p.evaluate(function () {
        return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (doc) { return doc && doc.plan; });
      });
      // And the other way, onto "Switch back to Free", in a page loaded
      // afresh: a button that has been busy has setBusy's own guard against
      // the repeats, and this one has not been, so the guard the page gives
      // it is the one held. Without it, Enter held on "Switch it on (no
      // payment)" opened the downgrade confirmation 3 times in the 5 repeats
      // sent here.
      await openPlans('#premium-cta');
      await p.focus('#premium-cta');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      held.toPremium = await holdEnter(currentPlan, 'premium-cta');
      held.toPremium.plan = await p.evaluate(function () {
        return window.ZC.store.getUser(window.ZC.auth.current.uid).then(function (doc) { return doc && doc.plan; });
      });
      const allHeld = Object.keys(held).every(function (key) { return held[key].settled && held[key].repeats === 5; });
      t.check('and a held Enter presses none of the controls the focus is handed to: one photo goes, nothing is saved, no confirmation opens and the plan stays switched',
        allHeld && held.removeOfTwo.photos === 1 && held.removeOnly.photoError === '' && held.discard.saves === 0 &&
          held.retract.rows === 1 && held.retract.opened === 0 && held.backToFree.plan === 'free' && held.backToFree.opened === 0 &&
          held.toPremium.plan === 'premium' && held.toPremium.opened === 0,
        (allHeld ? '' : 'a press did not settle or the repeats were not all sent, so this tested nothing — ') +
          'photos left ' + held.removeOfTwo.photos + ', then ' + (held.removeOnly.photoError ? 'an error' : 'no error') +
          '; saves ' + held.discard.saves +
          '; reports left ' + held.retract.rows + ', opened ' + held.retract.opened + '; plan ' + held.backToFree.plan +
          ', opened ' + held.backToFree.opened + ', then ' + held.toPremium.plan + ', opened ' + held.toPremium.opened +
          '; repeats ' + Object.keys(held).map(function (key) {
          return (held[key].settled ? '' : 'unsettled ') + held[key].repeats;
        }).join('/'));

      // Those see the focus dropped the way the Chromium running them drops
      // it. Chromium 141 (in Playwright 1.56) has it on <body> within the task
      // that disables a button, so each of the three that disable one reads
      // the focus before disabling it. Here the buttons' `disabled` setter
      // takes the focus off a button in the step that disables it, and the
      // older way is checked whichever Chromium runs this.
      const dropAtOnce = function () {
        return p.evaluate(function () {
          const native = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
          window.__zcDroppedAtOnce = 0;
          Object.defineProperty(HTMLButtonElement.prototype, 'disabled', {
            configurable: true,
            enumerable: native.enumerable,
            get: native.get,
            set: function (value) {
              const had = document.activeElement === this;
              native.set.call(this, value);
              if (!had || !value) return;
              if (document.activeElement === this) this.blur();
              if (document.activeElement === document.body) window.__zcDroppedAtOnce += 1;
            }
          });
        });
      };
      const droppedAtOnce = function () { return p.evaluate(function () { return window.__zcDroppedAtOnce; }); };
      await p.emulateMedia({ reducedMotion: null });
      await openProfile();
      await dropAtOnce();
      await addPhotos(1, 5);
      await p.fill('#input-photo', 'https://example.com/handed-6.jpg');
      await p.focus('#btn-add-photo');
      const atOnce = { sixth: await enterUntil(photosAre, 6) };
      await openDiscard();
      atOnce.discard = await enterUntil(noDialog);
      atOnce.droppedOnTheProfile = await droppedAtOnce();
      // On Free whatever the repeats above did to the plan.
      await p.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'free', planSince: null });
      });
      await openPlans('#premium-cta');
      await dropAtOnce();
      await p.focus('#premium-cta');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      atOnce.toPremium = await enterUntil(currentPlan, 'premium-cta');
      atOnce.droppedOnThePlans = await droppedAtOnce();
      t.check('and so they do where the focus is dropped on <body> the moment a button is disabled',
        atOnce.droppedOnTheProfile >= 2 && atOnce.droppedOnThePlans >= 1 &&
          atOnce.sixth === 'BUTTON "Remove photo 6"' && atOnce.discard === 'BUTTON#save-btn "Save changes"' &&
          atOnce.toPremium === 'BUTTON#free-cta "Switch back to Free"',
        JSON.stringify(atOnce));

      // And a press from the keyboard whose work lands while the window or tab
      // is not in front is handed on all the same. :focus-visible is false on
      // everything in a window that is not in front, and the ring was read
      // when the work landed: in Chromium's full build, with the call held
      // while another tab was in front, a plan switch or a retraction
      // confirmed from the keyboard was not handed on, and the focus was on
      // <body> when the page came back. The headless Chromium Playwright
      // launches here keeps document.hasFocus() true with another page brought
      // to the front, focus emulation off (measured), so the page cannot be
      // put behind another. Instead the call the press waits on is held, and
      // while it is, :focus-visible is answered no, the way Chromium answers
      // it in a window that is not in front, until the work has landed and
      // two frames have passed.
      const holdCall = function (method) {
        return p.evaluate(function (name) {
          const store = window.ZC.store;
          const real = store[name];
          window.__zcCallHeld = false;
          store[name] = function () {
            const self = this;
            const args = arguments;
            store[name] = real;
            window.__zcCallHeld = true;
            return new Promise(function (resolve) { window.__zcLetGo = resolve; })
              .then(function () { return real.apply(self, args); });
          };
        }, method);
      };
      const awayUntil = async function (done, arg) {
        const held = await p.waitForFunction(function () { return window.__zcCallHeld === true; }, null, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        await p.evaluate(function () {
          const native = Element.prototype.matches;
          window.__zcInFront = function () { Element.prototype.matches = native; };
          Element.prototype.matches = function (selector) {
            return selector === ':focus-visible' ? false : native.apply(this, arguments);
          };
          if (window.__zcLetGo) window.__zcLetGo();
        });
        const settled = await p.waitForFunction(done, arg === undefined ? null : arg, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        await p.evaluate(twoFrames);
        await p.evaluate(function () { window.__zcInFront(); });
        return (held ? '' : 'never held, ') + (settled ? '' : 'never settled, ') + await focusOn();
      };
      const away = {};
      await openPlans('#free-cta');
      await holdCall('updateUser');
      await p.focus('#free-cta');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      await p.keyboard.press('Tab');
      await p.keyboard.press('Enter');
      away.backToFree = await awayUntil(currentPlan, 'free-cta');
      await fileTwoReports();
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(rowsAre, 2);
      await holdCall('retractReport');
      await openRetract();
      await p.keyboard.press('Enter');
      away.retract = await awayUntil(rowsAre, 1);
      t.check('and so they are when the work lands with the window not in front, where no ring shows: a plan switch and a retraction confirmed from the keyboard',
        away.backToFree === 'BUTTON#premium-cta "Switch to Premium (no payment)"' && away.retract === 'BUTTON "Retract"',
        JSON.stringify(away));

      // And a Retract the focus is moved to while a retraction is out keeps
      // it, on the same report's button once the list is drawn again. The
      // focus was taken by its row: with three reports listed, the first
      // retracted from the keyboard and Tab pressed while it was out, the
      // focus went from the second report's Retract to the third's when the
      // list lost its first row. The call is held, so the Tab lands while it
      // is out, and each Retract is told apart by the name in its row. The
      // reports are all taken back after, through the store, so the section
      // after this one starts from none.
      const retractOn = function () {
        return p.evaluate(function () {
          const node = document.activeElement;
          const row = node && node.closest ? node.closest('#reports-list li') : null;
          const who = row ? row.querySelector('strong') : null;
          return {
            on: !node || node === document.body ? 'BODY' : node.tagName + ' "' + (node.textContent || '').trim() + '"',
            row: who ? who.textContent : ''
          };
        });
      };
      await p.evaluate(function () {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        const others = window.ZC.SEED_PROFILES.map(function (doc) { return doc.uid; })
          .filter(function (uid) { return uid !== me; });
        return others.slice(0, 3).reduce(function (chain, uid) {
          return chain.then(function () { return store.reportUser(me, uid, 'other', ''); });
        }, Promise.resolve());
      });
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(rowsAre, 3);
      await holdCall('retractReport');
      await openRetract();
      await p.keyboard.press('Enter');
      const movedHeld = await p.waitForFunction(function () { return window.__zcCallHeld === true; }, null, { timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      await p.keyboard.press('Tab');
      const movedTo = await retractOn();
      await p.evaluate(function () { if (window.__zcLetGo) window.__zcLetGo(); });
      const movedSettled = await p.waitForFunction(rowsAre, 2, { timeout: 5000 })
        .then(function () { return true; }, function () { return false; });
      await p.evaluate(twoFrames);
      const movedAfter = await retractOn();
      await p.evaluate(function () {
        const store = window.ZC.store;
        const me = window.ZC.auth.current.uid;
        return store.getMyReports(me).then(function (reports) {
          return Promise.all(reports.map(function (report) { return store.retractReport(me, report.about); }));
        });
      });
      const movedOnTo = movedHeld && movedTo.on === 'BUTTON "Retract"' && movedTo.row !== '';
      t.check('and a Retract the focus is moved to while a retraction is out keeps it, on that report\'s button once the list is drawn again',
        movedOnTo && movedSettled && movedAfter.on === 'BUTTON "Retract"' && movedAfter.row === movedTo.row,
        (movedOnTo ? '' : 'the focus was not on another report\'s Retract while the retraction was held, so this tested nothing — ') +
          'moved to ' + JSON.stringify(movedTo.row) + ', after ' + movedAfter.on + ' in ' + JSON.stringify(movedAfter.row) +
          (movedSettled ? '' : ', never settled'));

      // A press made with the mouse is not handed on. A click focuses the
      // button it lands on too, without a ring, and handed on from a click
      // the focus went unseen to the next control: the Space a mouse user
      // presses to scroll the page then removed the photo after the one
      // clicked away, or the sixth photo just added with Add photo, pressed
      // Save after Discard, and opened another confirmation after a
      // retraction or a plan switch. Left where Chromium drops it, on <body>,
      // the Space scrolls the page, as it did before any focus was handed on.
      // (A click on a button the keyboard had already given the focus keeps
      // its ring, and that press is handed on with the ring.) So each is
      // clicked here, the page is put back at its top, and Space is pressed:
      // it may press nothing, and it has to move the page. Under reduced
      // motion, so the page is back at its top at once. The Space's own
      // scroll is animated whatever that setting says (two frames after it,
      // Chromium 158 had moved the page 40 to 57px of the 609 it goes on a
      // phone and the 636 on a desktop), so it is read once the page has
      // stopped moving.
      await p.emulateMedia({ reducedMotion: 'reduce' });
      const stopped = function () {
        return new Promise(function (resolve) {
          const started = Date.now();
          let last = -1;
          let still = 0;
          (function frame() {
            const y = window.scrollY;
            still = y === last ? still + 1 : 0;
            last = y;
            if (still >= 5 || Date.now() - started > 3000) resolve();
            else requestAnimationFrame(frame);
          })();
        });
      };
      // What a Space can press on the page this is called on: the profile's
      // saves, and confirmations opened.
      const countPresses = function () {
        return p.evaluate(function () {
          const store = window.ZC.store;
          const real = store.updateUser;
          window.__zcSpaceSaves = 0;
          window.__zcSpaceOpened = 0;
          store.updateUser = function () {
            window.__zcSpaceSaves += 1;
            return real.apply(store, arguments);
          };
          new MutationObserver(function (records) {
            records.forEach(function (record) {
              Array.prototype.forEach.call(record.addedNodes, function (node) {
                if (node.classList && node.classList.contains('modal-backdrop')) window.__zcSpaceOpened += 1;
              });
            });
          }).observe(document.body, { childList: true });
        });
      };
      // A click, then `done` held in the page and two frames passed. A click
      // that never settles is said in the result, rather than stopping the
      // spec.
      const clickUntil = async function (selector, done, arg) {
        await p.click(selector);
        const settled = await p.waitForFunction(done, arg === undefined ? null : arg, { timeout: 5000 })
          .then(function () { return true; }, function () { return false; });
        await p.evaluate(twoFrames);
        return settled;
      };
      // Where the click left the focus, then Space from the top of the page:
      // what it pressed, and how far down it moved the page. A confirmation
      // the Space opened is dismissed, so that the next click can reach the
      // page behind it.
      const spaceAfterClick = async function (settled) {
        const focus = await focusOn();
        const inTree = await focusInTree();
        const before = await p.evaluate(function () {
          window.scrollTo(0, 0);
          window.__zcSpaceSaves = 0;
          window.__zcSpaceOpened = 0;
          return {
            photos: document.querySelectorAll('#photo-grid .photo-remove').length,
            rows: document.querySelectorAll('#reports-list li').length
          };
        });
        await p.evaluate(twoFrames);
        await p.keyboard.press('Space');
        // A Space that pressed a button scrolls nothing, so the scroll is
        // waited for a second at most.
        await p.waitForFunction(function () { return window.scrollY > 0; }, null, { timeout: 1000 })
          .catch(function () {});
        await p.evaluate(stopped);
        const after = await p.evaluate(function (was) {
          return {
            photosKept: document.querySelectorAll('#photo-grid .photo-remove').length + ' of ' + was.photos,
            rowsKept: document.querySelectorAll('#reports-list li').length + ' of ' + was.rows,
            saves: window.__zcSpaceSaves,
            opened: window.__zcSpaceOpened,
            moved: Math.round(window.scrollY)
          };
        }, before);
        if (after.opened) {
          await p.keyboard.press('Escape');
          await p.waitForFunction(noDialog, null, { timeout: 5000 }).catch(function () {});
        }
        return Object.assign({ settled: settled, focus: focus, inTree: inTree }, after);
      };
      const kept = function (pair) { return pair.split(' of ')[0] === pair.split(' of ')[1]; };
      // One case on one short line, since the runner shows 160 characters of
      // it: the focus only when it is somewhere other than <body>.
      const said = function (label, after, keys) {
        return label + ': ' + (after.settled ? '' : 'never settled, ') + keys.map(function (key) {
          return key.replace(/[A-Z]/g, function (c) { return ' ' + c.toLowerCase(); }) + ' ' + after[key];
        }).join(', ') + ', moved ' + after.moved + 'px' + (after.focus === 'BODY' ? '' : ', focus on ' + after.focus);
      };
      const clicked = {};
      await openProfile();
      await countPresses();
      await addPhotos(1, 3);
      clicked.removePhoto2Of3 = await spaceAfterClick(await clickUntil(removeButton(2), photosAre, 2));
      await openProfile();
      await countPresses();
      await addPhotos(1, 5);
      await p.fill('#input-photo', 'https://example.com/handed-6.jpg');
      clicked.sixthFromAddPhoto = await spaceAfterClick(await clickUntil('#btn-add-photo', photosAre, 6));
      t.check('a press made with the mouse is not handed on: Remove photo, and Add photo with the sixth photo, clicked, leave the next Space to scroll the page rather than remove a photo nobody pointed at',
        ['removePhoto2Of3', 'sixthFromAddPhoto'].every(function (key) {
          return clicked[key].settled && kept(clicked[key].photosKept) && clicked[key].moved > 0;
        }),
        said('Remove photo 2 of 3', clicked.removePhoto2Of3, ['photosKept']) + '; ' +
          said('the sixth', clicked.sixthFromAddPhoto, ['photosKept']));

      // The six unsaved photos are the edit Discard takes away.
      await p.click('#discard-btn');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      clicked.discard = await spaceAfterClick(await clickUntil('.modal-foot .btn-danger', noDialog));
      await fileTwoReports();
      await p.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(rowsAre, 2);
      await countPresses();
      await p.click('#reports-list li button');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      clicked.retract = await spaceAfterClick(await clickUntil('.modal-foot .btn-danger', rowsAre, 1));
      await p.evaluate(function () {
        return window.ZC.store.updateUser(window.ZC.auth.current.uid, { plan: 'premium', planSince: new Date().toISOString() });
      });
      await openPlans('#free-cta');
      await countPresses();
      await p.click('#free-cta');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      clicked.backToFree = await spaceAfterClick(await clickUntil('.modal-foot .btn-danger', currentPlan, 'free-cta'));
      await p.click('#premium-cta');
      await p.waitForSelector('.modal-backdrop .modal-foot');
      clicked.toPremium = await spaceAfterClick(await clickUntil('.modal-foot .btn-primary', currentPlan, 'premium-cta'));
      const confirmedByClick = ['discard', 'retract', 'backToFree', 'toPremium'];
      t.check('and nor is Discard, Retract or either plan switch confirmed with the mouse: the next Space scrolls the page rather than saving the profile or opening another confirmation',
        confirmedByClick.every(function (key) {
          const after = clicked[key];
          return after.settled && after.saves === 0 && after.opened === 0 && kept(after.rowsKept) && after.moved > 0;
        }),
        said('Discard', clicked.discard, ['saves', 'opened']) + '; ' + said('Retract', clicked.retract, ['rowsKept', 'opened']) + '; ' +
          said('to Free', clicked.backToFree, ['opened']) + '; ' + said('to Premium', clicked.toPremium, ['opened']));
      // Nor is the focus such a press leaves on <body>. A screen reader's
      // activation reaches the page as exactly this click, a pointerdown and
      // then a click with pointerType "mouse", and Chromium focuses what it
      // activates as a mouse press does, so no ring shows: with nothing handed
      // on, each of these ended on <body>, and the screen reader was moved to
      // the document, as before any focus was handed on. The focus goes to the
      // group or the heading around what the press took away, which no key
      // presses, and the Space checks above were read with it there. Each is
      // read as a screen reader is told it, from the accessibility tree.
      const landedOn = {
        removePhoto2Of3: '#photo-grid group "Photos, 2 of 6"',
        sixthFromAddPhoto: '#photo-grid group "Photos, 6 of 6"',
        discard: '#save-row group "Everything here is saved."',
        retract: '#reports-heading heading "Your reports"',
        backToFree: '#free-name heading "Free"',
        toPremium: '#premium-name heading "Premium"'
      };
      // The runner shows 160 characters of a check's line, so it names the
      // cases that missed first, and all six only when none did.
      const missedLanding = Object.keys(landedOn).filter(function (key) {
        return !(clicked[key].settled && clicked[key].inTree === landedOn[key]);
      });
      t.check('and the focus a press with the mouse leaves is on the group or the heading around what it took away, which no key presses, not on the document',
        missedLanding.length === 0,
        missedLanding.length
          ? missedLanding.map(function (key) {
            return key + ': ' + (clicked[key].settled ? '' : 'never settled, ') + clicked[key].inTree;
          }).join('; ')
          : Object.keys(landedOn).map(function (key) { return clicked[key].inTree.split(' ')[0]; }).join(', '));
      await p.emulateMedia({ reducedMotion: null });
      t.check('and the session that pressed them logs no errors', handed.errors.length === 0,
        handed.errors.slice(0, 3).join(' | '));
    } finally {
      await handed.context.close();
    }

    /* ---- the pane swap that was stranding people ---- */

    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.match-row, .new-match');
    const row = await page.$('.match-row');
    if (!row) {
      t.check('a conversation row is present to open', false, 'no .match-row rendered');
    } else {
      // The list as the browser exposes it. Links put straight into the <ul>
      // still make a list, but its children are then links, not list items,
      // which leaves a screen reader no items to count or to move between.
      // That is not the case today; this keeps it so.
      const listTree = await axChildRoles(page, '#match-list');
      const rowCount = await page.locator('#match-list .match-row').count();
      t.check('the conversation list reaches a screen reader as a list with one item per conversation',
        !!listTree && listTree.role === 'list' && rowCount > 0 &&
          listTree.children.length === rowCount &&
          listTree.children.every(function (role) { return role === 'listitem'; }),
        JSON.stringify({ tree: listTree, rows: rowCount }));

      // Each row's name, as the accessibility tree has it, must carry what the
      // row shows. An aria-label of name, unread count and stamp replaced the
      // row's content, so a screen reader heard "Devin A., 1 unread message,
      // last activity 1d" and never the message the row displays.
      // Matched by role and accessible name, which is what a screen reader
      // goes by: the preview and the stamp each row shows, in that order.
      const escape = function (text) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
      const shownRows = await page.locator('#match-list .match-row').evaluateAll(function (nodes) {
        return nodes.map(function (node) {
          const visible = function (selector) {
            const part = node.querySelector(selector).cloneNode(true);
            Array.prototype.forEach.call(part.querySelectorAll('.sr-only'), function (hidden) { hidden.remove(); });
            return part.textContent.replace(/\s+/g, ' ').trim();
          };
          return { id: node.dataset.matchId, preview: visible('.match-row-preview'), stamp: visible('.match-row-time') };
        });
      });
      const unnamed = [];
      for (const shown of shownRows) {
        const named = page.locator('#match-list').getByRole('link', {
          name: new RegExp(escape(shown.preview) + '.*' + escape(shown.stamp))
        });
        const ids = await named.evaluateAll(function (nodes) { return nodes.map(function (node) { return node.dataset.matchId; }); });
        if (!shown.preview || ids.indexOf(shown.id) === -1) unnamed.push(shown.id + ' shows "' + shown.preview + '"');
      }
      t.check('every conversation row is named by what it shows, the message included',
        shownRows.length > 0 && unnamed.length === 0,
        unnamed.length ? 'not in the name: ' + unnamed.join('; ') : shownRows.length + ' rows');

      await row.focus();
      const fromRow = await activeElement(page);
      t.check('a conversation row takes focus before it is opened',
        fromRow.isBody === false, JSON.stringify(fromRow.name));

      await page.keyboard.press('Enter');
      await page.waitForSelector('#chat-input', { state: 'visible' });
      const inThread = await activeElement(page);
      // The defect this spec was written after: focus fell to <body> here on a
      // phone, because opening repaints the list, destroys the row it came
      // from, and the one line that moved focus onward only ran when both
      // panes were visible.
      t.check('opening a conversation by keyboard puts focus inside the conversation',
        inThread.isBody === false && inThread.inChat === true, JSON.stringify(inThread));

      t.check('and specifically on the composer, which is what you came to do',
        inThread.id === 'chat-input', JSON.stringify(inThread.id));
    }

    // The new-matches strip opens the same conversations as the rows, and was a
    // bare link: Enter on it loaded the whole page again, which then took the
    // `?m=` it arrived with for a link somebody followed and left focus on
    // <body>. The marker is set on this document, so it survives only a pane
    // swap; a reload starts a document without it.
    await page.goto(ctx.base + '/matches.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#new-matches .new-match');
    await page.evaluate(function () { window.__zcStripDocument = true; });
    await page.locator('#new-matches .new-match').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#chat-input', { state: 'visible' });
    const fromStrip = await page.evaluate(function () {
      const node = document.activeElement;
      return {
        sameDocument: window.__zcStripDocument === true,
        focus: !node || node === document.body ? 'body' : (node.id ? '#' + node.id : node.tagName.toLowerCase())
      };
    });
    t.check('opening a new match from the strip swaps the pane in place and puts focus on the composer',
      fromStrip.sameDocument && fromStrip.focus === '#chat-input', JSON.stringify(fromStrip));

    /* ---- focus is never scrolled under the header or the tab bar ---- */

    // The header is sticky and the phone's tab bar is fixed, and both are
    // translucent and blurred. When Tab or Shift+Tab moves focus to a control
    // off screen, the browser scrolls it flush to the edge of the viewport —
    // which is where the bar is — unless the page says how much of that edge
    // is taken. Nothing did, and the focused control landed entirely under a
    // bar, a smear behind its icons (WCAG 2.2, 2.4.11 Focus Not Obscured).
    // Measured by this walk: on a phone, 16 of the 184 stops it makes — 7 of
    // them under the tab bar going forwards, 9 under the header going
    // backwards — and on a desktop, 7 of the profile's under the header going
    // backwards.
    //
    // Under reduced motion, so each scroll lands before the press returns and
    // is read without waiting for it: html's smooth scrolling ends where the
    // instant one does, but only later. Both pages are walked both ways,
    // because the header hides what Shift+Tab reaches and the tab bar what
    // Tab reaches.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const buried = [];
    let walked = 0;
    for (const name of ['settings.html', 'profile.html']) {
      for (const key of ['Tab', 'Shift+Tab']) {
        await page.goto(ctx.base + '/' + name, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector(name === 'profile.html' ? '#profile-main:not(.hidden) #interest-groups input' : '#theme-group');
        await page.waitForSelector('[data-zc-nav] .nav-links', { state: 'attached' });
        // Forwards starts from the top of the page; backwards from the last
        // control in <main>, with the page scrolled to its end.
        await page.evaluate(function (backwards) {
          if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
          if (!backwards) {
            window.scrollTo(0, 0);
            return;
          }
          window.scrollTo(0, document.scrollingElement.scrollHeight);
          const controls = Array.prototype.filter.call(
            document.querySelectorAll('main a[href], main button:not([disabled]), main input:not([disabled]), main select, main textarea'),
            function (node) { return node.getClientRects().length > 0; });
          controls[controls.length - 1].focus();
        }, key === 'Shift+Tab');
        let stops = 0;
        for (let i = 0; i < 160; i += 1) {
          await page.keyboard.press(key);
          const stop = await page.evaluate(function () {
            const node = document.activeElement;
            const main = document.querySelector('main');
            if (!node || !main || !main.contains(node)) return null;
            // A chip's or a switch's input is hidden inside its label, and
            // the label is what a person sees take focus.
            const box = (node.tagName === 'INPUT' && node.closest('label')) || node;
            const rect = box.getBoundingClientRect();
            const under = [['header', '[data-zc-nav]'], ['tab bar', '[data-zc-tabbar]']].filter(function (bar) {
              const element = document.querySelector(bar[1]);
              if (!element || getComputedStyle(element).display === 'none') return false;
              const edge = element.getBoundingClientRect();
              return rect.top >= edge.top - 0.5 && rect.bottom <= edge.bottom + 0.5;
            }).map(function (bar) { return bar[0]; });
            return {
              label: (node.getAttribute('aria-label') || (box.textContent || '').trim() || node.name || node.id || node.tagName)
                .replace(/\s+/g, ' ').slice(0, 30),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              under: under[0] || ''
            };
          });
          // Out of <main>: through the header or the tab bar on the way in,
          // or past the last control on the way out.
          if (!stop) {
            if (stops > 0) break;
            continue;
          }
          stops += 1;
          if (stop.under) {
            buried.push(name + ' ' + key + ': "' + stop.label + '" at y ' + stop.top + '..' + stop.bottom + ' under the ' + stop.under);
          }
        }
        walked += stops;
      }
    }
    // Walked both ways, settings and the profile make 184 stops in <main>; a
    // walk that found far fewer stopped early and would pass by looking at
    // nothing.
    t.check('no control the keyboard reaches is scrolled to where the header or the tab bar covers it',
      walked >= 150 && buried.length === 0,
      walked + ' stops walked, ' + buried.length + ' covered' + (buried.length ? ': ' + buried.slice(0, 3).join('; ') : ''));

    // That offset is for <main>'s controls, and the walk above records only
    // those. The header's own controls sit inside the band it keeps clear and
    // never leave the screen, so while it applied to them as well the browser
    // took every one of them for covered: Shift+Tab out of <main> on a page
    // scrolled part-way down moved the page up about 400px for each header
    // link it reached, all of them in view all along. So each page starts
    // part-way down and is walked backwards out of <main> through the header,
    // and no stop there may move it. Then the focus steps into the header and
    // straight back to a control parked under the header, and that step has
    // to bring it out: lifting the offset for the header must not lift it for
    // <main> as well.
    const jumped = [];
    const returns = [];
    let headerStops = 0;
    let lowestStart = Infinity;
    for (const name of ['settings.html', 'profile.html']) {
      await page.goto(ctx.base + '/' + name, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(name === 'profile.html' ? '#profile-main:not(.hidden) #interest-groups input' : '#theme-group');
      await page.waitForSelector('[data-zc-nav] .nav-links', { state: 'attached' });
      // Part-way down, with the focus on the first control in <main> and
      // nothing scrolled to show it.
      const start = await page.evaluate(function () {
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
        window.scrollTo(0, Math.min(900, document.scrollingElement.scrollHeight - window.innerHeight));
        Array.prototype.find.call(
          document.querySelectorAll('main a[href], main button:not([disabled]), main input:not([disabled]), main select, main textarea'),
          function (node) { return node.getClientRects().length > 0; }).focus({ preventScroll: true });
        return Math.round(window.scrollY);
      });
      lowestStart = Math.min(lowestStart, start);
      let stops = 0;
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press('Shift+Tab');
        const stop = await page.evaluate(function () {
          const node = document.activeElement;
          const nav = document.querySelector('[data-zc-nav]');
          if (!node || !nav || !nav.contains(node)) return null;
          return {
            label: (node.getAttribute('aria-label') || (node.textContent || '').trim() || node.tagName).replace(/\s+/g, ' ').slice(0, 30),
            y: Math.round(window.scrollY)
          };
        });
        if (!stop) {
          if (stops > 0) break;
          continue;
        }
        stops += 1;
        if (stop.y !== start) jumped.push(name + ': "' + stop.label + '" moved the page from y ' + start + ' to ' + stop.y);
      }
      headerStops += stops;

      // The same control, 10px from the top of the screen: inside the
      // viewport, so only the offset says it has to move.
      const parked = await page.evaluate(function () {
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
        const first = Array.prototype.find.call(
          document.querySelectorAll('main a[href], main button:not([disabled]), main input:not([disabled]), main select, main textarea'),
          function (node) { return node.getClientRects().length > 0; });
        first.setAttribute('data-zc-parked', '');
        const box = (first.tagName === 'INPUT' && first.closest('label')) || first;
        window.scrollBy(0, box.getBoundingClientRect().top - 10);
        first.focus({ preventScroll: true });
        return Math.round(box.getBoundingClientRect().top);
      });
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      returns.push(await page.evaluate(function (parkedAt) {
        const first = document.querySelector('[data-zc-parked]');
        first.removeAttribute('data-zc-parked');
        const back = document.activeElement === first;
        const top = ((first.tagName === 'INPUT' && first.closest('label')) || first).getBoundingClientRect().top;
        const edge = document.querySelector('[data-zc-nav]').getBoundingClientRect().bottom;
        return {
          ok: back && parkedAt < edge && top >= edge - 0.5,
          text: (back ? 'back' : 'not back') + ' on the control parked at y ' + parkedAt + ', now at ' + Math.round(top) +
            ', the header ending at ' + Math.round(edge)
        };
      }, parked));
    }
    await page.emulateMedia({ reducedMotion: null });
    // A page that started at the top could not be scrolled up by anything,
    // and a walk that never reached the header looked at nothing.
    t.check('focus moved into the sticky header leaves a page scrolled part-way down where it was',
      lowestStart >= 300 && headerStops >= 2 && jumped.length === 0,
      headerStops + ' header stops from y >= ' + lowestStart + ', ' + jumped.length + ' moved the page' +
        (jumped.length ? ': ' + jumped.slice(0, 3).join('; ') : ''));
    t.check('and focus moved back out of it into <main> is still kept clear of the header',
      returns.length === 2 && returns.every(function (r) { return r.ok; }),
      returns.map(function (r) { return r.text; }).join('; '));

    /* ---- a save refused for want of a "Show me" box says why ---- */

    // Save preferences with every "Show me" box unticked is refused: the
    // error shows under the boxes and the focus moves to the first one. The
    // error reached nothing a screen reader reads. Chromium 158's tree gave
    // the focused box the name "Women", no description and invalid "false",
    // the group no description either, and no live region was written to,
    // where the page's other fields each name their error as a description
    // and are marked invalid. So the boxes are unticked and the save pressed
    // from the keyboard, and each box is read from the tree rather than from
    // its attributes, which can name an id the page does not have.
    const showMe = ['#interested-woman', '#interested-man', '#interested-nonbinary', '#interested-other'];
    const readShowMe = async function () {
      const got = await page.evaluate(function (boxes) {
        const node = document.activeElement;
        return {
          focus: !node || node === document.body ? 'body' : (node.id ? '#' + node.id : node.tagName.toLowerCase()),
          ticked: boxes.filter(function (box) { return document.querySelector(box).checked; }),
          error: document.getElementById('error-interested').textContent
        };
      }, showMe);
      got.boxes = [];
      for (const box of showMe) got.boxes.push({ box: box, tree: await axDescription(page, box) });
      return got;
    };
    await page.goto(ctx.base + '/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(function () { return document.getElementById('input-email').value !== ''; });
    for (const box of showMe) {
      await page.focus(box);
      if (await page.isChecked(box)) await page.keyboard.press('Space');
    }
    await page.focus('#save-discovery');
    await page.keyboard.press('Enter');
    // Allowed to time out: a save that shows no error is the failure the
    // next check exists to report, by name.
    await page.waitForFunction(function () {
      return document.getElementById('error-interested').textContent !== '';
    }, null, { timeout: 5000 }).catch(function () {});
    const refusedShowMe = await readShowMe();
    const showMeFlagged = refusedShowMe.error !== '' && refusedShowMe.focus === showMe[0] &&
      refusedShowMe.boxes.every(function (b) {
        return !!b.tree && b.tree.description.indexOf(refusedShowMe.error) !== -1 && b.tree.invalid === 'true';
      });
    t.check('Save preferences refused with no "Show me" box ticked leaves the focus on the first box, and the accessibility tree describes every box by the error and has it invalid',
      showMeFlagged, JSON.stringify(refusedShowMe));

    // And both come off with the error. Ticking a box clears it, and a box
    // left invalid would go on telling a screen reader something is wrong
    // after the page has stopped saying so. The Space ticks the box the
    // focus was put on. Held to the boxes having been flagged above, or there
    // was nothing to take off.
    await page.keyboard.press('Space');
    await page.waitForFunction(function () {
      return document.getElementById('error-interested').textContent === '';
    }, null, { timeout: 5000 }).catch(function () {});
    const tickedShowMe = await readShowMe();
    t.check('and ticking a box takes the error out of every box\'s description and none is left invalid',
      showMeFlagged && tickedShowMe.ticked.length === 1 && tickedShowMe.error === '' &&
        tickedShowMe.boxes.every(function (b) {
          return !!b.tree && b.tree.description.indexOf(refusedShowMe.error) === -1 && b.tree.invalid !== 'true';
        }),
      JSON.stringify(tickedShowMe));

    /* ---- the daily-limit banner: said once, not once a second ---- */

    // Last, because it moves the clock, and the clock stays moved for the
    // rest of this browser context. Half past eleven is inside the final hour,
    // where the countdown reads minutes and seconds and the banner's sentence
    // is a different sentence every second: the worst case, in which a live
    // region wrapped round the countdown has something new to say once a
    // second.
    const now = new Date();
    await page.clock.install({ time: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 30, 0) });

    // The live regions that are rendered, and what they hold, while there are
    // still likes left and the banner is display:none. Taken once the hint
    // under the deck shows the budget, because the banner is painted in the
    // same call and only after the first card: any earlier, it is hidden
    // whatever the budget says.
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    await page.waitForFunction(function () {
      return /likes left today/.test((document.getElementById('usage-hint') || {}).textContent || '');
    }, null, { timeout: 5000 }).catch(function () {});
    const quiet = await page.evaluate(function (selector) {
      const regions = {};
      document.querySelectorAll(selector).forEach(function (node) {
        if (node.id && node.getClientRects().length) regions[node.id] = (node.textContent || '').trim();
      });
      const banner = document.getElementById('limit-banner');
      return {
        regions: regions,
        hint: ((document.getElementById('usage-hint') || {}).textContent || '').trim(),
        bannerShown: !!(banner && banner.getClientRects().length)
      };
    }, LIVE_REGIONS);
    // The snapshot is only worth comparing against if it really was taken with
    // likes left. Taken with them already spent, it would hold what the page
    // says while the banner is up, and a banner that is its own live region
    // would then pass below for an announcement once its countdown moved on.
    const hadLikesLeft = /^[1-9]\d* of \d+ likes left today/.test(quiet.hint) && !quiet.bannerShown;
    // Rendered is not the same as exposed: aria-hidden or visibility:hidden on
    // a region like these, which never takes focus, leaves it on the page but
    // keeps it from a screen reader, and the browser's tree then gives it the
    // role 'none'. (Focus is why that qualifier is there: Chromium's tree
    // keeps a focused button's own role through aria-hidden.) So each region's
    // role is read now, while it is still quiet.
    const quietRoles = {};
    for (const id of Object.keys(quiet.regions)) {
      const node = await axChildRoles(page, '#' + id);
      quietRoles[id] = node ? node.role : 'none';
    }
    const unexposed = Object.keys(quietRoles).filter(function (id) { return quietRoles[id] === 'none'; });

    // Spend what is left of today's likes through the store, as that many
    // right swipes would, and come back to the deck so it paints the banner
    // from them.
    await page.evaluate(function () {
      const uid = window.ZC.auth.current.uid;
      return window.ZC.store.canSpend(uid, 'likes').then(function (budget) {
        return window.ZC.store.bumpUsage(uid, 'likes', budget.remaining);
      });
    });
    await page.goto(ctx.base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#deck-stack .swipe-card');
    await page.waitForSelector('#limit-banner:not(.hidden)');
    // Allowed to time out: a page that never announces the limit is the
    // failure the next check exists to report, by name, rather than the spec
    // stopping here.
    await page.waitForFunction(function (selector) {
      return Array.prototype.some.call(document.querySelectorAll(selector), function (node) {
        return /midnight/i.test(node.textContent || '');
      });
    }, LIVE_REGIONS, { timeout: 5000 }).catch(function () {});

    // A region that is display:none until the moment it has something to say
    // is not exposed to a screen reader before that moment, so its sentence
    // arrives with it rather than as a change to it. The one that speaks has
    // to have been on the page already, exposed and not yet saying it.
    const speaking = await page.evaluate(function (selector) {
      return Array.prototype.filter.call(document.querySelectorAll(selector), function (node) {
        const text = node.textContent || '';
        return /\blikes\b/i.test(text) && /midnight/i.test(text);
      }).map(function (node) {
        return { id: node.id || node.className || node.tagName, text: (node.textContent || '').trim() };
      });
    }, LIVE_REGIONS);
    const announcer = speaking.filter(function (region) {
      return Object.prototype.hasOwnProperty.call(quiet.regions, region.id) &&
        unexposed.indexOf(region.id) === -1 && quiet.regions[region.id] !== region.text;
    })[0];
    t.check('running out of likes is announced, by a live region that was on the page before there was anything to say',
      hadLikesLeft && !!announcer,
      (hadLikesLeft ? '' : 'no likes left before: ' + JSON.stringify(quiet.hint) +
        ', banner ' + (quiet.bannerShown ? 'up' : 'down') + '; ') +
        (unexposed.length ? 'rendered but not exposed before: ' + unexposed.join(', ') + '; ' : '') +
        JSON.stringify(speaking) + ' rendered before: ' + Object.keys(quiet.regions).join(', '));

    // And then it is left alone. The countdown is watched as well as every
    // live region, so a countdown that had stopped could not pass this by
    // silence.
    const ticking = await page.evaluate(function (selector) {
      return new Promise(function (resolve) {
        const changed = {};
        const observers = Array.prototype.map.call(document.querySelectorAll(selector), function (node) {
          const observer = new MutationObserver(function (records) {
            const key = node.id || node.className || node.tagName;
            changed[key] = (changed[key] || 0) + records.length;
          });
          observer.observe(node, { subtree: true, childList: true, characterData: true });
          return observer;
        });
        const countdown = document.getElementById('limit-text');
        const shown = [countdown ? countdown.textContent : ''];
        const ticks = new MutationObserver(function () { shown.push(countdown.textContent); });
        if (countdown) ticks.observe(countdown, { subtree: true, childList: true, characterData: true });
        window.setTimeout(function () {
          observers.forEach(function (observer) { observer.disconnect(); });
          ticks.disconnect();
          resolve({
            liveChanges: changed,
            ticks: shown.length - 1,
            distinct: shown.filter(function (text, i) { return shown.indexOf(text) === i; }).length,
            last: shown[shown.length - 1]
          });
        }, 3500);
      });
    }, LIVE_REGIONS);
    t.check('and the countdown under it keeps ticking without any live region repeating it',
      ticking.ticks >= 2 && ticking.distinct >= 2 && Object.keys(ticking.liveChanges).length === 0,
      JSON.stringify(ticking));

    // Once means once for as long as the banner is up and what it says
    // stands, and the countdown is not the only thing that comes back to it.
    // A like refused under the banner, on the day it went up for, repaints it
    // on the way to saying why, in the deck's own region; the region that
    // made the announcement must not be written to again, as it has nothing
    // new to say. (Said again when a read under the banner does change what
    // it says, as 01-deck holds it to, from round 31.) Where no region made
    // it, whichever regions are saying the banner's sentence are held to the
    // same, so a banner that is its own live region is too. The deck's region
    // has to change, or the refusal never ran and the quiet would prove
    // nothing.
    const said = announcer ? [announcer.id] : speaking.map(function (region) { return region.id; });
    await page.evaluate(function (selector) {
      const changed = {};
      const observers = Array.prototype.map.call(document.querySelectorAll(selector), function (node) {
        const observer = new MutationObserver(function (records) {
          const key = node.id || node.className || node.tagName;
          changed[key] = (changed[key] || 0) + records.length;
        });
        observer.observe(node, { subtree: true, childList: true, characterData: true });
        return observer;
      });
      window.__zcLiveWrites = { changed: changed, observers: observers };
    }, LIVE_REGIONS);
    await page.focus('#deck-stack .swipe-card');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(function () {
      return /unavailable/i.test((document.getElementById('deck-status') || {}).textContent || '');
    }, null, { timeout: 5000 }).catch(function () {});
    const refused = await page.evaluate(function () {
      const watch = window.__zcLiveWrites;
      delete window.__zcLiveWrites;
      watch.observers.forEach(function (observer) { observer.disconnect(); });
      return {
        liveChanges: watch.changed,
        deck: ((document.getElementById('deck-status') || {}).textContent || '').trim()
      };
    });
    t.check('and a like refused under it is said by the deck, without the region that announced it being written to again',
      (refused.liveChanges['deck-status'] || 0) > 0 &&
        said.every(function (id) { return !refused.liveChanges[id]; }),
      JSON.stringify({ watched: said, liveChanges: refused.liveChanges, deck: refused.deck }));
  }
};
