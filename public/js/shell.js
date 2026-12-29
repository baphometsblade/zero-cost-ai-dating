/* ==========================================================================
   Zero Cost AI Dating — what every companion page shares

   The link past the header, the header, the tab bar on phones, the footer,
   and the few pieces more than one page draws: a companion's face, the card
   that starts a visitor off, and the offer of a bigger plan. The matching
   demo's pages have a shell of their own (app.js), because their accounts
   live in the browser and these do not.

   ZC.shell:
     url(path)            a path that works from this page, in a folder or not
     people()             the 31 companions, from data/companions.json
     person(uid)          one of them, or null
     face(person, extra)  their picture as an <img>
     label()              "AI character", the badge that goes beside a name
     startCard(options)   the one-tap start, for a page that needs a visitor
     offer(options)       the plans, in a dialog, and the waiting list
     chats(again)         this visitor's conversations, asked for once
     unread(n)            the number on Chats
     day(iso)             a date in words
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;
  if (ZC.shell) return;
  if (!ZC.util || !ZC.api) {
    console.error('[zc] shell.js needs js/utils.js and js/api.js to be loaded first.');
    return;
  }
  const el = ZC.util.el;

  const PLAN_NAMES = { free: 'Free', plus: 'Plus', action: 'Action' };

  // Links are resolved against the folder this script came from, so they hold
  // from companions/<name>.html as well as from the pages beside it.
  const SRC = (document.currentScript && document.currentScript.src) || '';
  const BASE = SRC.replace(/js\/shell\.js(?:[?#].*)?$/, '');
  function url(path) { return BASE + path; }

  /* ------------------------------------------------------------------------
     Header, tab bar and footer
     ------------------------------------------------------------------------ */

  const NAV = [
    { key: 'companions', href: 'companions.html', label: 'Companions', icon: '👋' },
    { key: 'chat', href: 'chat.html', label: 'Chats', icon: '💬' },
    { key: 'create', href: 'create.html', label: 'Create', icon: '🎨' },
    { key: 'account', href: 'account.html', label: 'Account', icon: '🔑' }
  ];
  const FOOT = [
    ['plans.html', 'Plans'], ['terms.html', 'Terms'], ['privacy.html', 'Privacy'], ['refunds.html', 'Refunds and cancelling'],
    ['safety.html', 'Safety'], ['swipe.html', 'The matching demo']
  ];

  /** Which of NAV this page is, or ''. */
  function here() {
    const path = window.location.pathname.replace(/\.html$/, '');
    if (/\/companions\/[^/]+$/.test(path)) return 'companions';
    const name = path.split('/').pop();
    return NAV.some(function (item) { return item.key === name; }) ? name : '';
  }

  /** The count on Chats: a number to look at, and the same in words to hear. */
  function badge(item) {
    return item.key !== 'chat' ? null : [
      ' ',
      el('span', { class: 'nav-badge', dataset: { unread: '' }, attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'sr-only', dataset: { unreadSaid: '' } })
    ];
  }

  function navItem(item, kind, active) {
    const mine = item.key === active;
    return el('a', {
      class: kind + (mine ? ' is-active' : ''),
      attrs: { href: url(item.href), 'aria-current': mine ? 'page' : null }
    }, kind === 'nav-link' ? [item.label, badge(item)] : [
      el('span', { class: 'tabbar-icon', text: item.icon, attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'tabbar-label', text: item.label }),
      badge(item)
    ]);
  }

  function mount() {
    const active = here();
    document.body.insertBefore(el('header', { class: 'nav', dataset: { zcNav: '' }, attrs: { role: 'banner' } }, [
      el('div', { class: 'nav-inner' }, [
        el('a', { class: 'nav-brand', text: 'Zero Cost Dating', attrs: { href: url('index.html') } }),
        el('nav', { class: 'nav-links', attrs: { 'aria-label': 'Primary' } }, NAV.map(function (item) { return navItem(item, 'nav-link', active); }))
      ])
    ]), document.body.firstChild);
    // The first thing the keyboard reaches, out of sight until then: a way past
    // the header's links to what the page is for (WCAG 2.4.1).
    const main = document.getElementById('main');
    if (main) document.body.insertBefore(el('a', { class: 'skip-link', text: 'Skip to content', attrs: { href: '#main' }, on: { click: skip } }), document.body.firstChild);
    document.body.appendChild(el('nav', { class: 'tabbar', dataset: { zcTabbar: '' }, attrs: { 'aria-label': 'Sections' } },
      NAV.map(function (item) { return navItem(item, 'tabbar-item', active); })));
    document.body.classList.add('has-tabbar');

    const foot = document.querySelector('footer[data-foot]');
    if (foot) {
      foot.append(
        el('p', { text: 'Every companion here is an AI character. None of them is a real person. For adults aged 18 and over.' }),
        el('nav', { class: 'foot-links', attrs: { 'aria-label': 'About this site' } }, FOOT.map(function (link) {
          return el('a', { text: link[1], attrs: { href: url(link[0]) } });
        }))
      );
    }
  }

  /**
   * Where the skip link goes: the first thing a page marked with data-skip-to
   * that can be seen, such as the box a message is typed in, or else #main.
   * Not by following #main, as moving to a fragment is a history step, and
   * chat.html draws its conversation again on every one.
   * @param {MouseEvent} event
   */
  function skip(event) {
    event.preventDefault();
    const main = document.getElementById('main');
    const to = ZC.util.$$('[data-skip-to]').find(function (node) { return node.getClientRects().length > 0; }) || main;
    // #main takes the focus only for as long as it has it.
    if (to === main && !main.hasAttribute('tabindex')) {
      main.setAttribute('tabindex', '-1');
      main.addEventListener('blur', function () { main.removeAttribute('tabindex'); }, { once: true });
    }
    to.focus();
  }

  function unread(n) {
    const shown = n > 0 ? (n > 99 ? '99+' : String(n)) : '';
    ZC.util.$$('[data-unread]').forEach(function (node) { node.textContent = shown; });
    ZC.util.$$('[data-unread-said]').forEach(function (node) { node.textContent = shown ? ', ' + shown + ' unread' : ''; });
  }

  /* ------------------------------------------------------------------------
     The companions
     ------------------------------------------------------------------------ */

  let list = null;
  function people() {
    if (!list) {
      list = fetch(url('data/companions.json')).then(function (res) {
        if (!res.ok) throw new Error('answered ' + res.status);
        return res.json();
      }).catch(function (err) {
        list = null;
        throw err;
      });
    }
    return list;
  }

  async function person(uid) {
    return (await people()).find(function (one) { return one.uid === uid; }) || null;
  }

  /**
   * A companion's picture. The name is always written beside it, so it says
   * nothing to a screen reader unless it is told to.
   * @param {{uid: string, name: string}} who
   * @param {{class?: string, alt?: string, cut?: boolean}} [extra] `cut` for the
   *   large one, which stands on whatever colour is behind it
   * @returns {HTMLElement}
   */
  function face(who, extra) {
    const how = extra || {};
    // Made by a visitor: an initial on the colour they picked, which comes from
    // the of-<colour> class of whatever this is put in.
    if (who.made) return el('span', { class: (how.class || 'avatar') + ' made-face', text: Array.from(who.name)[0].toUpperCase(), attrs: { 'aria-hidden': 'true' } });
    const drawn = ZC.util.portraitOf(who.uid, how.cut ? 'cut' : undefined);
    return el('img', {
      class: how.class || 'avatar',
      attrs: {
        src: drawn ? url(drawn) : ZC.util.avatarDataUri(who.uid, who.name),
        alt: how.alt || '', width: 96, height: how.cut ? 112 : 96, decoding: 'async'
      }
    });
  }

  function label() {
    return el('span', { class: 'badge ai-label', text: 'AI character' });
  }

  /* ------------------------------------------------------------------------
     This visitor
     ------------------------------------------------------------------------ */

  let asked = null;
  /** Their conversations. Asking is also what brings today's messages in. */
  function chats(again) {
    if (!ZC.api.known()) return Promise.resolve({ ok: true, chats: [], me: null });
    if (!asked || again) {
      // Asking may bring in today's daily message, and "today" is the
      // visitor's: the same time zone a message is sent with (chat.js).
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      asked = ZC.api.ask('/chats' + (zone ? '?zone=' + encodeURIComponent(zone) : '')).then(function (said) {
        if (said.ok) unread(said.chats.reduce(function (sum, c) { return sum + c.unread; }, 0));
        return said;
      });
    }
    return asked;
  }

  /**
   * The card a page shows somebody with no chats yet. One tap says they are an
   * adult and starts them off; there is nothing to fill in.
   * @param {{title: string, text: string, button?: string, done: Function}} options
   * @returns {HTMLElement}
   */
  function startCard(options) {
    const problem = el('p', { class: 'field-error', attrs: { role: 'alert' } });
    const button = el('button', {
      class: 'btn btn-primary btn-lg', text: options.button || 'I\'m 18 or over. Start', attrs: { type: 'button' },
      on: {
        click: async function () {
          ZC.ui.setBusy(button, true, 'Starting…');
          problem.textContent = '';
          const said = await ZC.api.start();
          ZC.ui.setBusy(button, false);
          if (said.ok) options.done(said.me);
          else problem.textContent = ZC.api.why(said);
        }
      }
    });
    return el('section', { class: 'card start-card' }, [
      el('div', { class: 'card-body stack' }, [
        el('h2', { text: options.title }),
        el('p', { text: options.text }),
        el('div', { class: 'row' }, [button]),
        problem,
        el('p', { class: 'field-hint' }, [
          'No email, no password. By starting you agree to the ',
          el('a', { text: 'terms', attrs: { href: url('terms.html') } }), ' and ',
          el('a', { text: 'privacy page', attrs: { href: url('privacy.html') } }), '. Been here before? ',
          el('a', { text: 'Use your private code', attrs: { href: url('account.html#code') } }), '.'
        ])
      ])
    ]);
  }

  /** "300 messages a day", and the rest of what a plan's numbers mean. */
  function planLines(limits) {
    return [
      limits.messages.toLocaleString() + ' messages a day',
      'Each companion remembers up to ' + limits.memories + ' things about you',
      limits.daily === 1 ? 'One companion writes to you first each day' : 'Up to ' + limits.daily + ' companions write to you first each day',
      limits.made === 1 ? 'Create 1 companion of your own' : 'Create up to ' + limits.made + ' companions of your own'
    ];
  }

  /**
   * Offer a bigger plan. Nothing here takes money: while the plans are not on
   * sale it says so, and offers one email for the day they are.
   * @param {{title?: string, text?: string, needs?: string, join?: boolean}} [options]
   *   `join`: they pressed something that said it takes an email, so it starts there
   * @returns {Promise<void>}
   */
  let offering = false;
  async function offer(options) {
    if (offering) return;
    offering = true;
    try { await offered(options || {}); } finally { offering = false; }
  }
  async function offered(how) {
    // Somebody has pressed a button and is waiting to see something happen.
    const said = await ZC.api.ask('/health', undefined, 10000);
    if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
    ZC.api.count('offer');
    const mine = (ZC.api.me() || {}).plan || 'free';
    const order = ['plus', 'action'];
    const shown = order.slice(Math.max(order.indexOf(how.needs || 'plus'), order.indexOf(mine) + 1));
    const plans = shown.length ? shown : ['action'];

    const email = el('input', { class: 'input', attrs: { type: 'email', id: 'offer-email', autocomplete: 'email', placeholder: 'you@example.com', maxlength: 200 }, on: { keydown: function (event) {
      if (event.key === 'Enter' && !event.repeat && !event.isComposing) { event.preventDefault(); join.click(); }
    } } });
    const note = el('p', { class: 'field-hint', attrs: { role: 'status' }, text: 'One email when the plans open, and nothing else. ' + (ZC.api.known()
      ? 'It is deleted with the rest if you delete your chats.'
      : 'Nothing here can delete it yet. Once you start a chat in this browser, deleting your chats deletes it too.') });
    const pick = el('select', { class: 'select', attrs: { id: 'offer-plan' } }, plans.map(function (plan) {
      return el('option', { text: PLAN_NAMES[plan], attrs: { value: plan } });
    }));
    const join = el('button', {
      class: 'btn btn-secondary', text: 'Tell me when it opens', attrs: { type: 'button' },
      on: {
        click: async function () {
          ZC.ui.setBusy(join, true, 'Saving…');
          const answer = await ZC.api.join(email.value, pick.value);
          ZC.ui.setBusy(join, false);
          if (answer.ok) {
            join.disabled = true;
            note.textContent = 'Saved. You will get one email when ' + PLAN_NAMES[pick.value] + ' opens.';
          } else {
            note.textContent = answer.error === 'email' ? 'That does not look like an email address.' : ZC.api.why(answer);
          }
        }
      }
    });

    const body = el('div', { class: 'stack' }, [
      how.text ? el('p', { text: how.text }) : null,
      el('div', { class: 'offer-plans' }, plans.map(function (plan) {
        return el('section', { class: 'panel' }, [
          el('h3', { text: PLAN_NAMES[plan] }),
          el('ul', { class: 'plain-list' }, planLines(said.plans[plan]).map(function (line) { return el('li', { text: line }); }))
        ]);
      })),
      said.selling ? null : el('div', { class: 'stack stack-sm' }, [
        el('p', {}, [el('strong', { text: 'Not on sale yet.' }), ' Nobody can be charged, and there is no price to show until there is.']),
        el('label', { class: 'field-label', text: 'Your email', attrs: { for: 'offer-email' } }),
        email,
        plans.length > 1 ? el('label', { class: 'field-label', text: 'Plan', attrs: { for: 'offer-plan' } }) : null,
        plans.length > 1 ? pick : null,
        el('div', { class: 'row' }, [join]),
        note
      ])
    ]);
    const answer = await ZC.ui.modal({
      title: how.title || 'Bigger plans',
      body: body,
      fromTop: !how.join,
      actions: said.selling
        ? [{ id: 'close', label: 'Not now' }, { id: 'plans', label: 'See prices', variant: 'primary' }]
        : [{ id: 'close', label: 'Close', variant: 'primary' }]
    });
    if (answer === 'plans') window.location.href = url('plans.html');
  }

  /** "Tuesday 5 January", in this visitor's own words and clock. */
  function day(iso) {
    return new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  }

  ZC.shell = {
    url: url, people: people, person: person, face: face, label: label, startCard: startCard,
    offer: offer, chats: chats, unread: unread, day: day, planLines: planLines, PLAN_NAMES: PLAN_NAMES
  };

  mount();
  ZC.ui.mountToastHost();
  // chat.js asks for itself, and draws the answer.
  if (here() !== 'chat') chats();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(url('sw.js')).catch(function (err) {
      console.info('[zc] Service worker not registered:', err && err.message);
    });
  }
})();
