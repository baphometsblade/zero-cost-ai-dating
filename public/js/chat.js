/* ==========================================================================
   Zero Cost AI Dating — chatting with a companion

   chat.html lists this visitor's conversations, and chat.html?with=<uid> opens
   one. The server decides everything that matters: who somebody is, what is
   left of the day, what is remembered, what a date says next. This draws it.

   What it is careful about:
     - somebody new sees that this is an AI character before the first tap, and
       the badge stays beside the name for as long as the chat is open
     - a message that could not be sent goes back in the box, never away: in
       this tab, until it is sent or deleted, if its chat is not the open one
     - when the day's messages are gone it says when more come, and the offer
       of a bigger plan is a link beside that and not a wall in front of it
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  if (!ZC.shell || !ZC.api) return;
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const shell = ZC.shell;

  const ALOUD_KEY = 'zc.companion.aloud';
  /** What the landing page hands over: { uid, text } typed before arriving. */
  const SAY_KEY = 'zc.companion.say';
  const PAGE = 60;
  const REASONS = [
    ['hurtful', 'Hurtful or insulting'], ['sexual', 'Sexual'], ['dangerous', 'Dangerous advice'],
    ['underage', 'Somebody seemed to be under 18'], ['wrong', 'Pretended to be a real person'], ['other', 'Something else']
  ];

  const main = $('#main');
  const listBox = $('#chat-list');
  const listEmpty = $('#chat-list-empty');
  const pane = $('#chat-pane');

  /** What the list says when it is empty because there are no chats. */
  const noChats = Array.from(listEmpty.childNodes);

  /** The open conversation, or null. An answer for a view that has gone is drawn by landed(). */
  let open = null;
  /** The ones this visitor made, by uid. */
  let made = null;
  /** Whose chat, or whose card before the first tap, the pane has: the row to go back to. */
  let showing = null;

  /* ------------------------------------------------------------------------
     Who is who
     ------------------------------------------------------------------------ */

  function fromSpec(one) {
    return {
      uid: one.uid, name: one.spec.name, made: true, colour: one.spec.colour, pronouns: one.spec.pronouns,
      tagline: 'Made by you', hook: one.spec.about, age: one.spec.age, speech: { pitch: 1, rate: 1 },
      starters: ['What are you into?', 'Tell me about yourself', 'Tell me a joke', 'How was your day?']
    };
  }

  /**
   * A companion by uid: one of ours, or one this visitor made. Null for
   * neither, and only once the list of them has been read: a list that could
   * not be is thrown, because "nobody by that name" reads as deleted.
   */
  async function who(uid) {
    if (!/^made-/.test(uid)) return shell.person(uid);
    if (!ZC.api.known()) return null;
    if (!made || !made[uid]) {
      const said = await ZC.api.ask('/companions');
      if (!said.ok) throw Object.assign(new Error('companions'), { said: said });
      made = {};
      said.made.forEach(function (one) { made[one.uid] = fromSpec(one); });
    }
    return made[uid] || null;
  }

  /** Why who() threw. Our own companions come from a file, which has no answer to read. */
  function whyNot(err) {
    return err.said ? ZC.api.why(err.said) : 'The list of companions could not be loaded. Check your connection and try again.';
  }

  /** What an empty box says when something could not be read. */
  function trouble(words, again) {
    return [el('p', { text: words }), el('button', { class: 'btn btn-primary', text: 'Try again', attrs: { type: 'button' }, on: { click: again } })];
  }

  /**
   * A link to the list of chats, which is drawn here rather than loaded again.
   * The focus goes to the row of the chat that was left (route).
   * @param {{class?: string, text: string, attrs?: Object}} props for el()
   */
  function listLink(props) {
    return el('a', Object.assign({}, props, {
      attrs: Object.assign({ href: 'chat.html' }, props.attrs),
      on: { click: function (event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
        event.preventDefault();
        window.history.pushState(null, '', 'chat.html');
        route(true);
      } }
    }));
  }

  /** The class that carries a companion's own two colours (css/people.css). */
  function tint(person) { return 'of-' + (person.made ? person.colour : person.uid); }

  /* ------------------------------------------------------------------------
     The list
     ------------------------------------------------------------------------ */

  function when(iso) {
    const then = new Date(iso);
    return then.toDateString() === new Date().toDateString() ? ZC.util.fmtTime(iso)
      : then.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  /** Read the list again and draw what comes back, whatever it is. Being under 18 closes the page, as it does on arrival. */
  function againList() {
    return shell.chats(true).then(function (said) { return said.error === 'age' ? route() : drawList(said); });
  }

  async function drawList(said) {
    if (!said.ok) {
      // One dropped connection should not empty a list that was read a moment
      // ago, so the rows on the page stay. A browser that is nobody any more
      // has none to keep: they were somebody else's chats.
      if (listBox.children.length && said.error !== 'who') return;
      listBox.replaceChildren();
      listEmpty.replaceChildren.apply(listEmpty, said.error === 'who' ? [el('p', { text: ZC.api.why(said) })] : trouble(ZC.api.why(said), againList));
      listEmpty.classList.remove('hidden');
      return;
    }
    const rows = [];
    let missing = '';
    for (const chat of said.chats) {
      let person = null;
      try { person = await who(chat.with); } catch (err) { missing = whyNot(err); }
      if (!person) {
        missing = missing || 'A companion in one of them is no longer on this site.';
        continue;
      }
      const mine = open && open.person.uid === chat.with;
      const last = (chat.lastWho === 'you' ? 'You: ' : '') + String(chat.last || '').replace(/\s+/g, ' ');
      const row = el('a', {
        class: 'match-row ' + tint(person) + (mine ? ' is-active' : ''),
        attrs: { href: '?with=' + encodeURIComponent(chat.with), 'aria-current': mine ? 'true' : null },
        on: { click: function (event) {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
          event.preventDefault();
          window.history.pushState(null, '', '?with=' + encodeURIComponent(chat.with));
          route(true);
        } }
      }, [
        shell.face(person, { class: 'match-row-avatar' }),
        el('span', { class: 'match-row-body' }, [
          el('span', { class: 'match-row-name', text: person.name }),
          el('span', { class: 'match-row-preview', text: last, attrs: { dir: 'auto' } })
        ]),
        el('span', { class: 'chat-row-side' }, [
          el('span', { class: 'match-row-time', text: when(chat.at) }),
          chat.unread && !mine ? el('span', { class: 'nav-badge', text: String(chat.unread), attrs: { 'aria-label': chat.unread + ' unread' } }) : null
        ])
      ]);
      rows.push(el('li', {}, [row]));
    }
    // The rows are drawn again under whoever is on one of them, and the focus
    // stays on that chat's new row.
    const held = listBox.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    listBox.replaceChildren.apply(listBox, rows);
    if (held) (rowFor(held) || $('#chats-title')).focus();
    listEmpty.replaceChildren.apply(listEmpty, missing
      ? trouble('Not all of your chats are shown here. ' + missing, againList) : noChats);
    listEmpty.classList.toggle('hidden', rows.length > 0 && !missing);
  }

  /** The row in the list with this address, if there is one. */
  function rowFor(href) {
    return ZC.util.$$('.match-row', listBox).find(function (row) { return row.getAttribute('href') === href; }) || null;
  }

  /** Ask for the list again. One that cannot be had leaves the one on the page. */
  function freshList() {
    return shell.chats(true).then(function (list) { if (list.ok) drawList(list); });
  }

  /* ------------------------------------------------------------------------
     Reading aloud. The device's own voices, and only the ones that work on the
     device: a browser may offer others that send the words to a company.
     ------------------------------------------------------------------------ */

  const speech = window.speechSynthesis || null;
  const HER = /samantha|victoria|karen|moira|tessa|fiona|serena|zira|jenny|aria|hazel|susan|female/i;
  const HIM = /daniel|alex|fred|oliver|thomas|david|guy|george|mark|ryan|\bmale/i;

  function voices() {
    return speech ? speech.getVoices().filter(function (v) { return v.localService && /^en/i.test(v.lang); }) : [];
  }

  function voiceFor(person) {
    const all = voices();
    const want = /^she/.test(person.pronouns || '') ? HER : (/^he/.test(person.pronouns || '') ? HIM : null);
    const some = want ? all.filter(function (v) { return want.test(v.name); }) : all;
    const from = some.length ? some : all;
    return from.length ? from[ZC.util.hashString(person.uid) % from.length] : null;
  }

  function readAloud(person, text) {
    const voice = voiceFor(person);
    if (!voice) {
      ZC.ui.toast('This device has no voice of its own to read with.', 'info');
      return;
    }
    speech.cancel();
    const line = new window.SpeechSynthesisUtterance(text.replace(/\p{Extended_Pictographic}/gu, ''));
    line.voice = voice;
    line.lang = voice.lang;
    line.pitch = person.speech.pitch;
    line.rate = person.speech.rate;
    speech.speak(line);
  }

  function aloud(set) {
    try {
      if (set !== undefined) window.localStorage.setItem(ALOUD_KEY, set ? 'yes' : 'no');
      return window.localStorage.getItem(ALOUD_KEY) === 'yes';
    } catch (err) { return false; }
  }

  /* ------------------------------------------------------------------------
     One message
     ------------------------------------------------------------------------ */

  /** The cards that point to people who can help, and what the first button on each says. */
  const HELP = { crisis: 'Find a crisis line near you', harmed: 'Find a helpline near you' };

  /** Every number in those cards, and what a phone has to dial. */
  const DIAL = {
    '988': '988', '116 123': '116123', '13 11 14': '131114', '800 656 4673': '+18006564673', '800 799 7233': '+18007997233',
    '0808 500 2222': '08085002222', '0808 2000 247': '08082000247', '1800 737 732': '1800737732'
  };
  const NUMBERS = new RegExp('(\\b(?:' + Object.keys(DIAL).join('|') + ')\\b)');

  /** The server's words, with each number a link that calls it. */
  function callable(text) {
    return el('p', {}, text.split(NUMBERS).map(function (part) {
      return Object.hasOwn(DIAL, part) ? el('a', { text: part, attrs: { href: 'tel:' + DIAL[part] } }) : part;
    }));
  }

  /** Where to find help, big enough to press. The words above come from the server. */
  function helpLinks(card) {
    return el('div', { class: 'row' }, [
      el('a', { class: 'btn btn-secondary btn-sm', text: HELP[card], attrs: { href: 'https://findahelpline.com', target: '_blank', rel: 'noopener noreferrer' } }),
      el('a', { class: 'btn btn-ghost btn-sm', text: 'How we handle this', attrs: { href: 'safety.html#' + card } })
    ]);
  }

  function tools(chat, m) {
    const button = function (icon, name, act) {
      return el('button', { class: 'msg-tool', text: icon, attrs: { type: 'button', 'aria-label': name, title: name }, on: { click: act } });
    };
    return el('span', { class: 'msg-tools' }, [
      el('span', { class: 'msg-time', text: ZC.util.fmtTime(m.at) }),
      speech ? button('🔊', 'Listen', function () { readAloud(chat.person, m.body); }) : null,
      m.id ? button('⚑', 'Report this message', function () { report(chat, m); }) : null
    ]);
  }

  function bubble(chat, m) {
    const name = chat.person.name;
    if (m.kind === 'note') {
      const card = m.meta && HELP[m.meta.card] ? m.meta.card : null;
      return el('div', { class: card ? 'chat-help' : 'chat-note' }, [
        card ? callable(m.body) : el('p', { text: m.body }),
        card ? helpLinks(card) : null
      ]);
    }
    if (m.kind === 'photo' && m.meta && ZC.photos) {
      const scene = chat.scenes.find(function (s) { return s.id === m.meta.scene; });
      return el('div', { class: 'msg msg-them' }, [
        ZC.photos.bubble(Object.assign({ place: scene ? scene.label : 'a photo' }, m.meta), name), tools(chat, m)
      ]);
    }
    const mine = m.who === 'you';
    return el('div', { class: 'msg ' + (mine ? 'msg-me' : 'msg-them') }, [
      el('span', { class: 'sr-only', text: (mine ? 'You' : name) + ' said:' }),
      m.kind === 'daily' ? el('span', { class: 'msg-kind', text: 'Daily message, written by AI' }) : null,
      el('div', { class: 'msg-text', text: m.body, attrs: { dir: 'auto' } }),
      // They asked for a photo in words. Shown while there are any (companions.css).
      !mine && m.meta && m.meta.photo ? el('button', {
        class: 'btn btn-secondary btn-sm msg-offer', text: 'Choose a photo', attrs: { type: 'button' },
        on: { click: function () { askPhoto(chat, m.meta.photo); } }
      }) : null,
      mine ? el('span', { class: 'msg-time', text: ZC.util.fmtTime(m.at) }) : tools(chat, m)
    ]);
  }

  /** Whether a message is not on the page yet. It is from here on, and a photo is one they have had. */
  function unseen(chat, m) {
    if (m.id && chat.drawn.has(m.id)) return false;
    if (m.id) chat.drawn.add(m.id);
    if (m.kind === 'photo' && m.meta) {
      chat.had.push(m.meta.scene + '/' + m.meta.n);
      settled(chat, m.meta.scene, m.meta.sent);
    }
    return true;
  }

  /**
   * Put messages at the end, with a line where the day changes. One that is
   * there already is not drawn twice: a message sent again after its answer was
   * lost is answered with the lines that were saved the first time.
   */
  function add(chat, messages) {
    messages.forEach(function (m) {
      if (!unseen(chat, m)) return;
      const day = new Date(m.at).toDateString();
      if (day !== chat.lastDay) {
        chat.log.appendChild(el('span', { class: 'chat-day', text: day === new Date().toDateString() ? 'Today' : shell.day(m.at) }));
        chat.lastDay = day;
      }
      chat.log.appendChild(bubble(chat, m));
    });
    touchRow(messages);
    toEnd(chat);
  }

  /** The open chat's row in the list says the last thing said, without asking the server. */
  function touchRow(messages) {
    const last = messages.filter(function (m) { return m.kind !== 'note'; }).pop();
    const row = $('.match-row.is-active', listBox);
    if (!last || !row) return;
    $('.match-row-preview', row).textContent = (last.who === 'you' ? 'You: ' : '') + last.body.replace(/\s+/g, ' ');
    $('.match-row-time', row).textContent = when(last.at);
  }

  /**
   * Down to the newest thing. A card about where to find help is read from its
   * top, where the numbers are, and until they do something more, nothing that
   * comes in under it, such as a photo asked for earlier, moves it.
   */
  function toEnd(chat) {
    const last = Array.from(chat.log.children).filter(function (node) { return node.matches('.msg-me, .chat-help:not([data-read])'); }).pop();
    chat.log.scrollTop = chat.log.scrollHeight;
    if (last && last.classList.contains('chat-help')) {
      const above = chat.log.getBoundingClientRect().top - last.getBoundingClientRect().top;
      if (above > 0) chat.log.scrollTop -= above;
    }
  }

  /** They go on from what is there, so the card can make way for what they asked for. */
  function goOn(chat) {
    ZC.util.$$('.chat-help', chat.log).forEach(function (card) { card.dataset.read = ''; });
  }

  /**
   * And when what they went on to did not go. If numbers to call are still the
   * last thing said, they are still what has to be on the screen.
   * @returns {boolean} whether they are
   */
  function stillHelp(chat) {
    const last = ZC.util.$$('.msg, .chat-help', chat.log).pop();
    if (!last || !last.matches('.chat-help')) return false;
    delete last.dataset.read;
    return true;
  }

  /* ------------------------------------------------------------------------
     The strip under the messages: what to press next, and what is left
     ------------------------------------------------------------------------ */

  function chips(chat, items, act) {
    chat.chips.replaceChildren.apply(chat.chips, items.map(function (item, i) {
      return el('button', { class: 'icebreaker', text: item, attrs: { type: 'button' }, on: { click: function () { act(item, i); } } });
    }));
    chat.chips.classList.toggle('hidden', items.length === 0);
    // The strip takes its height from the messages, and would cover the last one.
    if (items.length) toEnd(chat);
  }

  /** Openers for a new chat, or the answers to a date's last line. */
  function drawChips(chat) {
    if (chat.closed) { chips(chat, []); return; }
    const last = chat.asked;
    if (chat.scene && last) {
      chips(chat, last.concat('End the date'), function (label, i) {
        if (i === last.length) endDate(chat);
        else step(chat, i);
      });
    } else if (!chat.turns) {
      chips(chat, chat.person.starters, function (label) { send(chat, label); });
    } else {
      chips(chat, []);
    }
  }

  function say(chat, text, kind) {
    chat.status.textContent = text || '';
    chat.status.classList.toggle('is-problem', kind === 'problem');
  }

  function drawLeft(chat, left) {
    if (left !== undefined && left !== null) chat.me.left = left;
    const n = chat.me.left;
    chat.left.textContent = n + (n === 1 ? ' message' : ' messages') + ' left today';
    chat.left.classList.toggle('is-low', n <= 5);
  }

  /** The one-line truth about who is writing the replies: 'simple' or 'ai', and a note is neither. */
  function drawMode(chat, mode) {
    if (mode === 'simple' || mode === 'ai') chat.simple.classList.toggle('hidden', mode === 'ai');
  }

  /** The day's messages are gone, or a plan does not have something. */
  function refused(chat, said) {
    if (said.error === 'age') { closeForAge(chat, said); return; }
    stillHelp(chat);
    if (said.error === 'day') {
      drawLeft(chat, 0);
      // Every try after the last message says the same, so the note takes the
      // place of the one before rather than adding another under it.
      if (chat.dayNote) chat.dayNote.remove();
      chat.dayNote = chat.log.appendChild(el('div', { class: 'chat-note' }, [
        el('p', { text: 'That was today\'s ' + said.cap + ' messages. More at ' + ZC.util.fmtTime(said.resets) + '. ' + chat.person.name + ' will still be here.' }),
        said.plan === 'action' ? null : el('button', {
          class: 'btn btn-secondary btn-sm', text: 'See what a bigger plan has', attrs: { type: 'button' },
          on: { click: function () { shell.offer({ needs: said.plan === 'free' ? 'plus' : 'action' }); } }
        })
      ]));
      toEnd(chat);
      say(chat, '');
      return;
    }
    if (said.error === 'plan') {
      shell.offer({ title: 'That one comes with ' + shell.PLAN_NAMES[said.needs], needs: said.needs });
      return;
    }
    say(chat, said.error === 'text' ? 'Messages can be up to ' + said.max + ' characters.' : ZC.api.why(said), 'problem');
    // Nothing more can be said here, so the way out is beside the words, and
    // the list is read again, now without them.
    if (said.error === 'with') {
      made = null;
      chat.status.append(' ', listLink({ text: 'Back to your chats' }));
      freshList();
    }
    // The server is what notices somebody in danger, and this did not come
    // from it, or came from it failing.
    if (!said.error || said.error === 'offline' || said.error === 'failed') whereHelpIs(chat);
    toEnd(chat);
  }

  function whereHelpIs(chat) {
    chat.status.append(' If you might hurt yourself or are in danger, ', el('a', { text: 'these people can help now', attrs: { href: 'safety.html' } }), '.');
  }

  /* ------------------------------------------------------------------------
     Sending
     ------------------------------------------------------------------------ */

  function waiting(chat) {
    return el('div', { class: 'msg msg-them', dataset: { waiting: '' } }, [
      el('div', { class: 'msg-text typing', attrs: { role: 'img', 'aria-label': chat.person.name + '\'s reply is being written by AI' } }, [el('i'), el('i'), el('i')])
    ]);
  }

  /** Messages that did not go: { text, sent } by uid. */
  function unsent(uid) { return ZC.api.tab('unsent')[uid]; }
  function keep(uid, back) { ZC.api.tab('unsent', uid, back); }

  /** The name the server knows one message by, so it can tell a second try from a second message. */
  function newId() {
    return Array.from(window.crypto.getRandomValues(new Uint8Array(24)), function (byte) { return (byte % 36).toString(36); }).join('');
  }

  /**
   * Words that did not go, put where their writer will find them: in front of
   * whatever is in the box of that chat, whichever view of it is open, or kept
   * until it is opened. Alone they keep the id they went with. With something
   * added they are a new message.
   */
  function giveBack(chat, words, id) {
    const uid = chat.person.uid;
    const view = viewOf(uid);
    const had = view ? view.input.value : (unsent(uid) || { text: '' }).text;
    const back = had.trim() ? { text: words + '\n' + had, sent: newId() } : { text: words, sent: id };
    keep(uid, back);
    if (view) {
      view.input.value = back.text;
      grow(view);
    } else {
      ZC.ui.toast('Your message to ' + chat.person.name + ' was not sent. It is waiting in the box of that chat.', 'warn', 8000);
    }
  }

  /** The open chat, if it is with this companion. */
  function viewOf(uid) { return open && open.person.uid === uid ? open : null; }

  /** An answer whose own view has gone: it is drawn in the one that is open now, or in the list. */
  function landed(chat, said) {
    const view = viewOf(chat.person.uid);
    if (said.error === 'age' || said.age) route();
    // Read again and not added to: this view may have been read after the
    // server saved the answer, and would show it twice.
    else if (view && (said.ok || said.error === 'option')) show(chat.person.uid);
    else if (view) refused(view, said);
    else if (said.ok) freshList();
  }

  async function send(chat, text) {
    const words = text.trim();
    if (!words || chat.busy || chat.closed) return;
    const uid = chat.person.uid;
    const back = unsent(uid);
    const id = back && back.text.trim() === words ? back.sent : newId();
    // An opener pressed again is also what is waiting in the box.
    if (chat.input.value.trim() === words) {
      chat.input.value = '';
      grow(chat);
    }
    if (!chat.input.value) keep(uid, null);
    chat.busy = true;
    goOn(chat);
    say(chat, '');
    chips(chat, []);
    const pending = el('div', { class: 'msg msg-me is-pending' }, [el('div', { class: 'msg-text', text: words, attrs: { dir: 'auto' } })]);
    const dots = waiting(chat);
    chat.log.append(pending, dots);
    toEnd(chat);

    // A reply that needs no model is back before the eye has moved. Half a
    // second leaves time to see your own message land first.
    const both = await Promise.all([ZC.api.ask('/chat', { with: uid, text: words, sent: id, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }), ZC.util.sleep(500)]);
    const said = both[0];
    chat.busy = false;
    unsay(chat);
    if (!said.ok) {
      giveBack(chat, words, id);
      if (chat.next) { handed(); giveBack(chat, chat.next, newId()); chat.next = ''; }
    }
    if (open !== chat) { landed(chat, said); return; }
    pending.remove();
    dots.remove();
    if (!said.ok) {
      refused(chat, said);
      drawChips(chat);
      return;
    }
    chat.turns += 1;
    add(chat, said.messages);
    if (said.age) { closeForAge(chat, said.age, true); return; }
    drawMode(chat, said.mode);
    drawLeft(chat, said.left === undefined && said.me ? said.me.left : said.left);
    drawChips(chat);
    const learned = said.remembered || [];
    if (learned.length) {
      say(chat, chat.person.name + ' will remember: ' + learned.join('; ') + '.');
      toEnd(chat);
      chat.memories = null;
    }
    if (said.bonus) {
      ZC.ui.toast('Your friend\'s invitation gave you both ' + said.bonus.messages + ' extra messages a day for ' + said.bonus.days + ' days.', 'success');
    }
    const reply = said.messages[said.messages.length - 1];
    if (aloud() && reply.kind === 'chat') readAloud(chat.person, reply.body);
    if (chat.next) {
      const next = chat.next;
      chat.next = '';
      handed();
      send(chat, next);
    }
  }

  function grow(chat) {
    chat.input.style.setProperty('height', 'auto');
    chat.input.style.setProperty('height', chat.input.scrollHeight + 2 + 'px');
  }

  /* ------------------------------------------------------------------------
     Guided dates
     ------------------------------------------------------------------------ */

  /** Remember what a date's last line offered, so the answers can be drawn. */
  function follow(chat, messages, scene) {
    chat.scene = scene || null;
    const last = chat.scene && messages.filter(function (m) { return m.kind === 'scene' && m.meta && m.meta.options; }).pop();
    chat.asked = last ? last.meta.options : null;
    chat.step = last ? last.meta.step : null;
  }

  async function dateCall(chat, body) {
    if (chat.busy) return;
    chat.busy = true;
    goOn(chat);
    say(chat, '');
    chips(chat, []);
    const said = await ZC.api.ask('/date', Object.assign({ with: chat.person.uid }, body));
    chat.busy = false;
    unsay(chat);
    // 'option': the date has moved on, in another tab or by an answer that was
    // lost on the way here. What is on the page is out of date, and nothing is wrong.
    if (open !== chat || said.error === 'option') { landed(chat, said); return; }
    if (said.ok) {
      follow(chat, said.messages, said.scene);
      add(chat, said.messages);
      if (said.left !== undefined) drawLeft(chat, said.left);
      if (said.remembered && said.remembered.length) {
        say(chat, chat.person.name + ' will remember that ' + said.remembered[0] + '.');
        toEnd(chat);
        chat.memories = null;
      }
      chat.turns += 1;
    } else {
      refused(chat, said);
    }
    drawChips(chat);
  }

  function step(chat, option) { return dateCall(chat, { option: option, step: chat.step }); }
  function endDate(chat) { return dateCall(chat, { stop: true }); }

  async function chooseDate(chat) {
    const group = 'zc-date';
    const first = chat.dates.find(function (d) { return d.open; });
    const body = el('div', { class: 'stack' }, [
      el('p', { class: 'text-muted', text: 'A short story for two, told in steps. You pick what happens next. Each answer is one of today\'s messages.' }),
      el('div', { class: 'date-list', attrs: { role: 'radiogroup', 'aria-label': 'Dates' } }, chat.dates.map(function (d) {
        return el('label', { class: 'date-pick' }, [
          el('input', { attrs: { type: 'radio', name: group, value: d.id, checked: d === first } }),
          el('span', {}, [
            el('strong', { text: d.title }), d.open ? null : el('span', { class: 'badge', text: shell.PLAN_NAMES[d.plan] }),
            el('span', { class: 'field-hint', text: d.about })
          ])
        ]);
      }))
    ]);
    const answer = await ZC.ui.modal({
      title: 'A date with ' + chat.person.name, body: body,
      actions: [{ id: 'cancel', label: 'Not now' }, { id: 'go', label: 'Start the date', variant: 'primary' }]
    });
    const pick = body.querySelector('input:checked');
    if (answer === 'go' && pick && open === chat) dateCall(chat, { date: pick.value });
  }

  /* ------------------------------------------------------------------------
     Photos (js/photos.js, server/photos.mjs)
     ------------------------------------------------------------------------ */

  /**
   * The name each photo was asked for by, until it comes or the server says it
   * will not. One whose answer was lost may have been made and counted, and is
   * the same photo only when it is asked for by the same name. Kept for the
   * tab and not for a view: making one takes half a minute, and they may have
   * left the chat or loaded the page again by then.
   */
  function awaited() { return ZC.api.tab('awaited'); }
  /** The ones this page is still waiting for an answer about. */
  const making = new Set();
  const askedFor = function (chat, scene) { return chat.person.uid + '/' + scene; };
  const MAKING = 'Making the photo. This can take half a minute.';
  const NOT_YET = 'Something is still on its way. Ask for the photo when it is here.';

  /** Keep the name a photo was asked for by, or forget it. */
  function noteOwed(key, sent) { ZC.api.tab('awaited', key, sent); }

  /** Nothing is on its way any more. Anything else said since stays, such as where to find help. */
  function unsay(chat) { if ([MAKING, NOT_YET].includes(chat.status.textContent)) say(chat, ''); }

  /** Nothing more is owed under this name: forget it, and the note that offers to ask again. */
  function settled(chat, scene, sent) {
    if (awaited()[askedFor(chat, scene)] === sent) noteOwed(askedFor(chat, scene), null);
    dropNote(chat, sent);
  }

  /** A chat just opened: what is still owed to it, less what has come. */
  function owed(chat, messages) {
    if (!ZC.photos) return;
    const mine = awaited();
    Object.keys(mine).filter(function (key) { return key.indexOf(chat.person.uid + '/') === 0; }).forEach(function (key) {
      const sent = mine[key];
      if (messages.some(function (m) { return m.kind === 'photo' && m.meta && m.meta.sent === sent; })) noteOwed(key, null);
      else if (making.has(sent)) { if (!chat.status.textContent) say(chat, MAKING); }
      else lostNote(chat, key.split('/')[1], sent, ZC.photos.LOST);
    });
  }

  /** Say that nobody knows whether a photo was made, with the button that finds out. */
  function lostNote(chat, scene, sent, problem) {
    chat.log.appendChild(el('div', { class: 'chat-note', dataset: { sent: sent } }, [
      el('p', { text: problem }),
      // Straight to the server and not by the list, which has nothing to offer
      // somebody whose last photo of the day this was.
      el('button', {
        class: 'btn btn-secondary btn-sm', text: 'Ask again', attrs: { type: 'button' },
        on: { click: function () { getPhoto(chat, scene); } }
      })
    ]));
    toEnd(chat);
  }

  function dropNote(chat, sent) {
    const note = $('[data-sent="' + sent + '"]', chat.log);
    if (!note) return;
    // The button pressed goes with it, and the focus must not.
    if (note.contains(document.activeElement)) chat.log.focus({ preventScroll: true });
    note.remove();
  }

  /** Pick one from the list, opened on `start`, and ask for it. */
  async function askPhoto(chat, start) {
    if (chat.busy || chat.choosing) return;
    let scene = null;
    chat.choosing = true;
    try { scene = await ZC.photos.choose(chat.person, start); } finally { chat.choosing = false; }
    // The chat may have been drawn again behind the list.
    const view = viewOf(chat.person.uid);
    if (scene && view && !view.closed) getPhoto(view, scene);
  }

  async function getPhoto(chat, scene) {
    if (chat.busy) { say(chat, NOT_YET); return; }
    const key = askedFor(chat, scene);
    const again = Object.hasOwn(awaited(), key);
    const sent = again ? awaited()[key] : newId();
    noteOwed(key, sent);
    making.add(sent);
    dropNote(chat, sent);
    chat.busy = true;
    goOn(chat);
    const dots = waiting(chat);
    chat.log.appendChild(dots);
    toEnd(chat);
    say(chat, MAKING);
    const got = await ZC.photos.ask(chat.person.uid, scene, chat.had, sent, again);
    making.delete(sent);
    // The chat may have been opened again meanwhile, with the photo in it, or been cleared.
    const here = awaited()[key] !== sent;
    chat.busy = false;
    dots.remove();
    unsay(chat);
    if (!got.lost) settled(chat, scene, sent);
    if (got.photo) {
      if (open === chat) add(chat, [{ id: got.id, who: 'them', kind: 'photo', body: got.photo.caption, meta: got.photo, at: got.at || new Date().toISOString() }]);
      else landed(chat, { ok: true });
      return;
    }
    const view = viewOf(chat.person.uid);
    if (!view || view.closed || here) return;
    unsay(view);
    // The note about it is under the numbers, and may be out of sight.
    if (stillHelp(view)) say(view, got.problem);
    if (got.lost) { lostNote(view, scene, sent, got.problem); return; }
    view.log.appendChild(el('div', { class: 'chat-note' }, [
      el('p', { text: got.problem }),
      got.plans ? el('a', { class: 'btn btn-secondary btn-sm', text: 'See the plans', attrs: { href: got.plans } }) : null
    ]));
    toEnd(view);
  }

  function submit(chat) {
    const text = chat.input.value;
    if (!text.trim() || chat.busy) return;
    chat.input.value = '';
    grow(chat);
    send(chat, text);
  }

  /* ------------------------------------------------------------------------
     What they remember, reporting, clearing
     ------------------------------------------------------------------------ */

  async function memories(chat) {
    if (!chat.memories) {
      const said = await ZC.api.ask('/open', { with: chat.person.uid });
      if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
      chat.memories = said.thread.memories;
    }
    const name = chat.person.name;
    const none = el('p', { class: 'text-muted', text: 'Nothing yet. Tell ' + name + ' something about yourself, or type "remember that" and the thing to keep.' });
    const problem = el('p', { class: 'field-error', attrs: { role: 'alert' } });

    /** One line of the panel: its box, and `save`, which answers '' or why it could not. */
    function line(m) {
      const input = el('input', { class: 'input', attrs: { type: 'text', value: m.fact, maxlength: 200, 'aria-label': 'What ' + name + ' remembers' } });
      const one = { input: input, changed: function () { return input.value.trim() !== m.fact; } };
      one.save = async function () {
        const said = await ZC.api.ask('/memory', { with: chat.person.uid, id: m.id, fact: input.value });
        if (!said.ok) return said.error === 'fact' ? 'That cannot be kept as a memory.' : ZC.api.why(said);
        m.fact = said.memory.fact;
        input.value = m.fact;
        save.disabled = true;
        forget.setAttribute('aria-label', 'Forget: ' + m.fact);
        return '';
      };
      const save = el('button', {
        class: 'btn btn-secondary btn-sm', text: 'Save', attrs: { type: 'button', disabled: true },
        on: { click: async function () {
          const why = await one.save();
          if (why) ZC.ui.toast(why, 'error');
        } }
      });
      input.addEventListener('input', function () { save.disabled = !one.changed(); });
      const forget = el('button', {
        class: 'btn btn-ghost btn-sm', text: 'Forget', attrs: { type: 'button', 'aria-label': 'Forget: ' + m.fact },
        on: { click: async function () {
          const said = await ZC.api.ask('/memory', { with: chat.person.uid, id: m.id, fact: null });
          if (!said.ok && said.status !== 404) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
          // A reply that landed meanwhile may have emptied this, to be read again.
          if (chat.memories) chat.memories = chat.memories.filter(function (other) { return other !== m; });
          lines = lines.filter(function (other) { return other !== one; });
          none.classList.toggle('hidden', lines.length > 0);
          // The focus goes with the button that had it, and Escape with the focus.
          const near = one.row.nextElementSibling || one.row.previousElementSibling;
          const dialog = one.row.closest('.modal');
          const had = one.row.contains(document.activeElement);
          one.row.remove();
          if (had && dialog) $(near ? 'button:last-child' : '.modal-foot .btn-primary', near || dialog).focus();
        } }
      });
      one.row = el('li', { class: 'memory' }, [input, save, forget]);
      return one;
    }

    let lines = chat.memories.map(line);
    none.classList.toggle('hidden', lines.length > 0);
    const body = el('div', { class: 'stack' }, [
      el('p', { class: 'field-hint', text: 'Only ' + name + ' uses these. ' + name + ' is written to skip health, faith, politics, money and passwords, but can miss some. You can delete anything here with Forget.' }),
      problem, none, el('ul', { class: 'plain-list memory-list' }, lines.map(function (one) { return one.row; }))
    ]);
    // Done is the large button, so it keeps what was corrected. A line that
    // cannot be saved brings the panel back as it was left.
    let why = '';
    let left = [];
    do {
      const closed = ZC.ui.modal({ title: 'What ' + name + ' remembers', body: body, actions: [{ id: 'done', label: 'Done', variant: 'primary' }] });
      problem.textContent = left.length ? 'Not saved: ' + left.join(', ') + '. ' + why : '';
      if (await closed !== 'done') return;
      left = [];
      for (const one of lines.filter(function (each) { return each.changed(); })) {
        const not = await one.save();
        if (!not) continue;
        why = not;
        left.push(one.input.value.trim() ? '"' + one.input.value.trim() + '"' : 'an empty line');
      }
    } while (left.length);
  }

  async function report(chat, m) {
    const pick = el('select', { class: 'select', attrs: { id: 'report-reason' } }, REASONS.map(function (r) {
      return el('option', { text: r[1], attrs: { value: r[0] } });
    }));
    // 500 are kept, and a report about a photo opens with which photo it is.
    const more = el('textarea', { class: 'textarea', attrs: { id: 'report-more', maxlength: m && m.kind === 'photo' ? 460 : 500, rows: 3 } });
    const problem = el('p', { class: 'field-error', attrs: { role: 'alert' } });
    const body = el('div', { class: 'stack' }, [
      problem,
      m ? el('blockquote', { class: 'report-quote', text: m.body }) : null,
      el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'What is wrong with it?', attrs: { for: 'report-reason' } }), pick]),
      el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Anything to add? (optional)', attrs: { for: 'report-more' } }), more]),
      el('p', { class: 'field-hint', text: m ? 'The site owner is shown this message and what you write here, and nothing else from your chat.' : 'The site owner is shown what you write here, and nothing from your chat.' })
    ]);
    // A report that did not go comes back as it was written, with the reason:
    // nobody should have to write this twice.
    let why = '';
    for (;;) {
      const closed = ZC.ui.modal({
        title: m ? 'Report this message' : 'Report ' + chat.person.name, body: body,
        actions: [{ id: 'cancel', label: 'Cancel' }, { id: 'send', label: 'Send report', variant: 'primary' }]
      });
      problem.textContent = why;
      if (await closed !== 'send') return;
      const said = await ZC.api.ask('/report', { with: chat.person.uid, message: m ? m.id : null, reason: pick.value, details: more.value });
      if (said.ok) { ZC.ui.toast('Report sent. Thank you.', 'success'); return; }
      why = said.error === 'report' ? 'That report could not be filed. You may have sent several today.' : 'This was not sent. ' + ZC.api.why(said);
    }
  }

  async function clear(chat) {
    const sure = await ZC.ui.confirm('This deletes every message with ' + chat.person.name + ' and everything ' + chat.person.name + ' remembers about you. It cannot be undone.',
      { title: 'Clear this chat?', confirmLabel: 'Clear it', variant: 'danger' });
    if (!sure) return;
    const said = await ZC.api.ask('/forget', { with: chat.person.uid });
    if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
    keep(chat.person.uid, null);
    Object.keys(awaited()).forEach(function (key) { if (key.indexOf(chat.person.uid + '/') === 0) noteOwed(key, null); });
    window.history.replaceState(null, '', 'chat.html');
    route(true);
  }

  async function menu(chat) {
    const name = chat.person.name;
    const row = function (id, title, text) {
      return el('button', { class: 'menu-row', attrs: { type: 'button' }, dataset: { pick: id } }, [el('strong', { text: title }), el('span', { class: 'field-hint', text: text })]);
    };
    const body = el('div', { class: 'menu' }, [
      row('memories', 'What ' + name + ' remembers', 'Read it, change it, or make ' + name + ' forget'),
      chat.person.made ? null : row('about', 'About ' + name, 'The whole story'),
      speech ? row('aloud', aloud() ? 'Stop reading replies aloud' : 'Read replies aloud', 'Uses your device\'s own voice. Nothing is sent anywhere') : null,
      row('report', 'Report ' + name, 'Something here is wrong'),
      row('clear', 'Clear this chat', 'Delete the messages and the memories')
    ]);
    // Each row closes the dialog through its own button, so focus goes back
    // to the menu button the way it does for any other dialog.
    let picked = null;
    body.addEventListener('click', function (event) {
      const button = event.target.closest('[data-pick]');
      if (!button) return;
      picked = button.dataset.pick;
      button.closest('.modal').querySelector('.modal-foot button').click();
    });
    await ZC.ui.modal({ title: name, body: body, actions: [{ id: 'close', label: 'Close' }] });
    if (picked === 'memories') memories(chat);
    if (picked === 'about') window.location.href = 'companions/' + chat.person.uid + '.html';
    if (picked === 'aloud') {
      const on = aloud(!aloud());
      if (!on && speech) speech.cancel();
      ZC.ui.toast(on ? 'Replies will be read aloud.' : 'Replies will not be read aloud.', 'info');
    }
    if (picked === 'report') report(chat, null);
    if (picked === 'clear') clear(chat);
  }

  /* ------------------------------------------------------------------------
     Drawing the conversation
     ------------------------------------------------------------------------ */

  /* On a phone one pane shows at a time, so with a chat open the list and its
     "Chats" heading are hidden, and the name of whoever the chat is with is
     the page's main heading. A wide window shows both, and keeps "Chats" as
     its only one. The width is the one in css/companions.css. */
  const narrow = window.matchMedia('(max-width: 899px)');
  narrow.addEventListener('change', function () {
    const name = $('#chat-name', pane);
    if (!name) return;
    if (narrow.matches) name.setAttribute('aria-level', '1');
    else name.removeAttribute('aria-level');
  });

  function head(person, chat) {
    return el('div', { class: 'chat-head' }, [
      listLink({ class: 'chat-back', text: '‹', attrs: { 'aria-label': 'All chats' } }),
      el('div', { class: 'chat-peer' }, [
        shell.face(person),
        el('div', { class: 'chat-who' }, [el('h2', { class: 'chat-name', text: person.name, attrs: { id: 'chat-name', tabindex: -1, 'aria-level': narrow.matches ? 1 : null } }), shell.label()])
      ]),
      chat ? el('button', { class: 'btn btn-ghost btn-sm chat-menu', text: 'More', attrs: { type: 'button', 'aria-haspopup': 'dialog' }, on: { click: function () { menu(chat); } } }) : null
    ]);
  }

  /**
   * Nobody may chat who has said they are under 18. One slip can be corrected.
   * @param {Object} chat
   * @param {{mayCorrect: boolean, charge?: string}} age what the server said about it
   * @param {boolean} [helped] whether the same message brought a card about
   *   where to find help, which stays, above this one
   */
  function closeForAge(chat, age, helped) {
    const help = helped ? ZC.util.$$('.chat-help', chat.log).pop() : null;
    chat.closed = true;
    chat.form.classList.add('hidden');
    chat.foot.classList.add('hidden');
    drawChips(chat);
    say(chat, '');
    chat.log.replaceChildren.apply(chat.log, (help ? [help] : []).concat(ageCard(age)));
    chat.log.scrollTop = 0;
  }

  /**
   * What became of the plan they pay for, by the server's word for it. Nobody
   * is told they will not be charged unless the payment service has said so.
   */
  function planAfter(charge) {
    const link = el('a', { text: 'your account page', attrs: { href: 'account.html#plan' } });
    if (charge === 'stopped') return ['Your plan will not renew, and nothing more will be charged.'];
    if (charge === 'ended') return ['Your plan has ended, and nothing more will be charged.'];
    if (charge === 'unsure') return ['Your plan could not be stopped just now. It will be tried again, and you can cancel it yourself on ', link, '.'];
    return ['If you have a plan, ', link, ' says whether it renews.'];
  }

  /** The same, for somebody who has just said it was a slip. */
  function planKept(charge, me) {
    if (charge === 'ended') return 'Your plan ended when you said that, because its last payment had not gone through. You can choose one again on the plans page.';
    if (charge === 'stopped' && me.cancelled) return 'Your plan was set not to renew when you said that. To keep it, go to your account page.';
    if (charge === 'unsure') return 'Your plan may have been set not to renew when you said that. Your account page says, and can keep it.';
    return me.cancelled ? 'Your plan is set not to renew. To keep it, go to your account page.' : '';
  }

  function ageCard(age) {
    return el('div', { class: 'chat-help' }, [
      el('h3', { text: 'Companions are for adults' }),
      el('p', { text: 'You said you are under 18, so the chats are closed on this browser.' }),
      el('p', {}, planAfter(age.charge)),
      age.mayCorrect ? el('button', {
        class: 'btn btn-secondary', text: 'I typed that wrong. I\'m 18 or over', attrs: { type: 'button' },
        on: { click: async function () {
          const said = await ZC.api.ask('/adult', { adult: true });
          if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
          // What they pay for was told to stop when they said it, in case nobody ever pressed this.
          const kept = planKept(age.charge, said.me);
          if (kept) ZC.ui.toast(kept, 'info', 12000);
          route();
        } }
      }) : null,
      el('p', {}, [
        'If you want somebody to talk to, call or text 988 in the US and Canada, call 116 123 in the UK and Ireland, or call 13 11 14 in Australia. ' +
          'Under-19s in the UK can call Childline on 0800 1111, and ',
        el('a', { text: 'findahelpline.com', attrs: { href: 'https://findahelpline.com', target: '_blank', rel: 'noopener noreferrer' } }), ' lists helplines everywhere else.'
      ])
    ]);
  }

  function shellFor(person, inside) {
    pane.className = 'chat ' + tint(person);
    pane.replaceChildren.apply(pane, inside);
  }

  /** Before the first tap: who this is, what this is, and one button. */
  function meet(person, text) {
    shellFor(person, [
      head(person, null),
      el('div', { class: 'chat-log chat-meet' }, [
        shell.face(person, { class: 'meet-face', cut: true }),
        shell.startCard({
          title: 'Say hi to ' + person.name,
          text: person.name + ' is an AI character, not a real person, and no human writes these replies. Keep it for fun and company. ' +
            'You need to be 18 or over.',
          button: 'I\'m 18 or over. Start chatting',
          done: function () { show(person.uid, text); }
        })
      ])
    ]);
  }

  /**
   * Draw one conversation.
   * @param {string} uid
   * @param {string} [text] to say once it is open
   * @param {boolean} [look] the visitor moved here, so the focus goes to the name
   *   at the top, the next Tab is inside the conversation, and a screen reader
   *   says whose it is
   * @param {Object} [read] what `/open` has just answered, so that it is not asked again
   */
  async function show(uid, text, look, read) {
    // The same chat drawn again keeps what is typed in it, and the caret, and
    // where to find help if it said so. Not for somebody else, though, who a
    // private code in another tab may have made of this browser: what this tab
    // keeps for a visitor is a new object for the next.
    const theirs = ZC.api.tab('unsent');
    const was = viewOf(uid) && viewOf(uid).theirs === theirs ? open : null;
    const typing = Boolean(was) && document.activeElement === was.input;
    open = null;
    showing = uid;
    main.dataset.open = 'yes';
    let person = null;
    let problem = '';
    try { person = await who(uid); } catch (err) { problem = whyNot(err); }
    if (!person) {
      pane.className = 'chat';
      pane.replaceChildren(el('div', { class: 'empty' }, problem ? trouble(problem, function () { show(uid, text); }) : [
        el('h2', { text: 'Nobody here by that name' }),
        el('a', { class: 'btn btn-primary', text: 'See all the companions', attrs: { href: 'companions.html' } })
      ]));
      if (look) $('.btn', pane).focus();
      return;
    }
    document.title = person.name + ' · Zero Cost AI Dating';
    if (!ZC.api.known()) {
      meet(person, text);
      if (look) $('#chat-name', pane).focus();
      return;
    }

    const chat = { person: person, theirs: theirs, me: {}, had: was ? was.had.slice() : [], drawn: new Set(), scenes: [], busy: false, next: '', closed: false, lastDay: '', turns: 0, scene: null, asked: null, step: null, dayNote: null };
    chat.log = el('div', { class: 'chat-log', attrs: { role: 'log', 'aria-label': 'Conversation with ' + person.name, tabindex: 0 } });
    chat.chips = el('div', { class: 'chat-chips hidden' });
    chat.status = el('p', { class: 'chat-status', attrs: { role: 'status' } });
    if (was && $('a[href="safety.html"]', was.status)) whereHelpIs(chat);
    chat.left = el('span', {});
    chat.input = el('textarea', {
      // data-skip-to: where the link past the header goes (js/shell.js).
      class: 'chat-input', dataset: { skipTo: '' }, attrs: { rows: 1, maxlength: 800, dir: 'auto', 'aria-label': 'Message ' + person.name, placeholder: 'Message ' + person.name },
      on: {
        input: function () {
          grow(chat);
          if (!chat.input.value) keep(uid, null);
        },
        keydown: function (event) {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          submit(chat);
        }
      }
    });
    chat.photo = el('button', { class: 'chat-extra hidden', text: '📷', attrs: { type: 'button', title: 'Ask for a photo', 'aria-label': 'Ask ' + person.name + ' for a photo' }, on: { click: function () { askPhoto(chat); } } });
    chat.date = el('button', { class: 'chat-extra', text: '🌙', attrs: { type: 'button', disabled: true, title: 'Go on a date', 'aria-label': 'Go on a date with ' + person.name }, on: { click: function () { chooseDate(chat); } } });
    // A press on Send with a finger or a mouse would take the focus from the
    // box, and a phone puts its keyboard away when the box loses it, after
    // every message. Cancelling the press keeps the focus where it is, and the
    // click that follows still sends. Both kinds of press, for a browser that
    // sends mousedown even so and moves the focus on that. Enter or Space on
    // the button, and a screen reader's own press, are clicks with no press
    // before them, so they work as they always did.
    const stay = function (event) { if (document.activeElement === chat.input) event.preventDefault(); };
    chat.form = el('form', { class: 'chat-form', on: { submit: function (event) { event.preventDefault(); submit(chat); } } }, [
      chat.date, chat.photo, chat.input,
      el('button', { class: 'chat-send', text: '➤', attrs: { type: 'submit', 'aria-label': 'Send' }, on: { pointerdown: stay, mousedown: stay } })
    ]);
    chat.simple = el('span', { class: 'hidden', text: 'Simple scripted replies for now' });
    chat.foot = el('p', { class: 'chat-foot' }, [chat.simple, chat.left]);
    shellFor(person, [head(person, chat), chat.log, chat.chips, chat.status, chat.form, chat.foot]);
    if (look) $('#chat-name', pane).focus();
    // The photos it had are the ones to go by until it has been read.
    const before = chat.had.length;
    const blank = el('div', {}, [ZC.ui.skeleton(3, 'skeleton-text')]);
    chat.log.appendChild(blank);
    open = chat;
    chat.input.value = (was && was.input.value) || (unsent(uid) || { text: '' }).text;
    if (chat.input.value) grow(chat);
    if (typing) {
      chat.input.focus();
      chat.input.setSelectionRange(was.input.selectionStart, was.input.selectionEnd);
    }

    // Photos are an extra: they are asked for at the same time, and a chat
    // does not wait long for the list of them.
    const photos = ZC.photos ? ZC.photos.list().catch(function () { return null; }) : Promise.resolve(null);
    const said = read || await ZC.api.ask('/open', { with: uid });
    // Nobody has to wait for this to say something, and what they said can be
    // answered first. It stays on the page, under what was said before it.
    if (open !== chat || chat.closed) return;
    if (said.error === 'age') { closeForAge(chat, said); return; }
    if (said.error === 'who') { meet(person, text); return; }
    if (!said.ok) {
      chat.form.classList.toggle('hidden', chat.log.lastChild === blank);
      // A companion deleted since the list of them was read: trying again
      // would only say so again.
      if (said.error === 'with') made = null;
      blank.replaceWith(el('div', { class: 'empty' }, said.error === 'with'
        ? [el('p', { text: ZC.api.why(said) }), listLink({ class: 'btn btn-primary', text: 'Back to your chats' })]
        : trouble(ZC.api.why(said), function () { show(uid, text); })));
      return;
    }
    const left = chat.me.left;
    chat.me = said.me;
    if (left < chat.me.left) chat.me.left = left;
    chat.dates = said.dates;
    chat.memories = chat.turns ? null : said.thread.memories;
    chat.turns = Math.max(chat.turns, said.thread.turns);
    // The last reply that says who wrote it: the day's share of the language
    // model may be gone, which "is there one" does not tell.
    const spoke = said.thread.messages.filter(function (m) { return m.who === 'them' && m.meta && m.meta.mode; }).pop();
    drawMode(chat, spoke ? spoke.meta.mode : said.me.chat);

    // One of the messages may be a photo, and its place is named in the list.
    const album = function (catalogue) {
      if (!catalogue) return;
      chat.scenes = catalogue.scenes;
      chat.photos = Boolean(catalogue.ready && (catalogue.companions || []).indexOf(uid) !== -1);
      chat.photo.classList.toggle('hidden', !chat.photos);
      chat.log.classList.toggle('has-photos', chat.photos);
    };
    photos.then(album);
    await Promise.race([photos, ZC.util.sleep(3000)]);
    if (open !== chat || chat.closed) return;

    chat.date.disabled = false;
    // A photo that is owed is drawn below, once it is known not to have come.
    const since = Array.from(chat.log.children).filter(function (node) { return node !== blank && !node.dataset.sent; });
    chat.log.replaceChildren();
    chat.had.splice(0, before);
    chat.lastDay = '';
    earlier(chat, said.thread.messages);
    follow(chat, said.thread.messages, said.thread.scene);
    add(chat, said.thread.messages);
    // A date begun after the numbers to call is what they went on to. Nothing
    // in the thread is theirs until they answer it.
    const newest = said.thread.messages[said.thread.messages.length - 1];
    if (newest && newest.kind === 'scene') { goOn(chat); toEnd(chat); }
    if (since.length) {
      const today = new Date().toDateString();
      if (chat.lastDay === today && since[0].classList.contains('chat-day')) since.shift();
      chat.lastDay = today;
      chat.log.append.apply(chat.log, since);
      toEnd(chat);
    }
    owed(chat, said.thread.messages);
    drawLeft(chat);
    if (!chat.busy) drawChips(chat);
    freshList();
    if (!text) return;
    if (chat.busy) chat.next = text;
    else { handed(); send(chat, text); }
  }

  /** A button for older messages, when there may be some. */
  function earlier(chat, messages) {
    if (messages.length < PAGE) return;
    const button = el('button', {
      class: 'btn btn-ghost btn-sm chat-earlier', text: 'Earlier messages', attrs: { type: 'button' },
      on: { click: async function () {
        ZC.ui.setBusy(button, true, 'Loading…');
        const said = await ZC.api.ask('/chat?with=' + encodeURIComponent(chat.person.uid) + '&before=' + messages[0].id);
        ZC.ui.setBusy(button, false);
        if (open !== chat) return;
        if (!said.ok) { say(chat, ZC.api.why(said), 'problem'); return; }
        const first = button.nextSibling;
        const from = chat.log.scrollHeight - chat.log.scrollTop;
        const box = document.createDocumentFragment();
        said.messages.forEach(function (m) { if (unseen(chat, m)) box.appendChild(bubble(chat, m)); });
        chat.log.insertBefore(box, first);
        chat.log.scrollTop = chat.log.scrollHeight - from;
        if (said.messages.length < PAGE) button.remove();
        else messages = said.messages;
      } }
    });
    chat.log.appendChild(button);
  }

  /* ------------------------------------------------------------------------
     Which conversation the address names
     ------------------------------------------------------------------------ */

  /**
   * What somebody already chose to say before they got here: one of the four
   * openers on a companion's page (&say=2), or what they typed on the landing
   * page. Taken out of the address, and kept until it is said (`show`), so
   * that going off to read the terms first does not lose it.
   */
  async function handedOver(uid) {
    const pick = Number(ZC.util.qs('say'));
    if (pick) {
      window.history.replaceState(null, '', '?with=' + encodeURIComponent(uid));
      const person = await who(uid).catch(function () { return null; });
      const text = (person && person.starters[pick - 1]) || '';
      try { window.sessionStorage.setItem(SAY_KEY, JSON.stringify({ uid: uid, text: text })); } catch (err) { /* said now or not at all */ }
      return text;
    }
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(SAY_KEY) || 'null');
      if (kept && kept.uid === uid && typeof kept.text === 'string') return kept.text.slice(0, 800);
    } catch (err) { /* nothing that can be read */ }
    handed();
    return '';
  }

  /** Those words have been said, or were for somebody else. */
  function handed() {
    try { window.sessionStorage.removeItem(SAY_KEY); } catch (err) { /* none kept */ }
  }

  /**
   * Draw what the address names.
   * @param {boolean} [moved] the visitor went here: a row, a link to the list,
   *   Back or Forward. The focus follows, as whatever had it may be gone: to the
   *   name of the chat that opens, or to the row of the one that was left, or
   *   to "Chats" when that row has gone too.
   * @param {Object} [read] what `/open` has just answered for that chat
   */
  async function route(moved, read) {
    if (speech) speech.cancel();
    const uid = ZC.util.qs('with');
    const left = showing;
    const list = shell.chats(true);
    if (uid) {
      const text = await handedOver(uid);
      await show(uid, text, moved, read);
    } else {
      open = null;
      showing = null;
      document.title = 'Chats · Zero Cost AI Dating';
      delete main.dataset.open;
      pane.className = 'chat chat-none';
      pane.replaceChildren(el('div', { class: 'empty' }, [
        el('h2', { text: 'Pick a chat' }),
        el('p', { text: 'Or meet somebody new.' }),
        el('a', { class: 'btn btn-primary', text: 'See all the companions', attrs: { href: 'companions.html' } })
      ]));
    }
    const said = await list;
    if (said.error === 'age' && !uid) {
      main.dataset.open = 'yes';
      pane.className = 'chat';
      pane.replaceChildren(ageCard(said));
    }
    if (!open || !said.ok) await drawList(said.error === 'age' ? { ok: true, chats: [] } : said);
    if (moved && !uid) (rowFor('?with=' + encodeURIComponent(left)) || $('#chats-title')).focus();
  }

  window.addEventListener('popstate', function () { route(true); });
  window.addEventListener('pagehide', function () { if (speech) speech.cancel(); });
  // Gone back to, with the browser having kept it whole: the chat may have gone
  // on in the pages after it, and what did not go there waits in its box here.
  // What is on the page stays until it has been read again, because with no
  // connection it is all there is, and it may be the numbers to call.
  window.addEventListener('pageshow', async function (event) {
    const chat = open;
    if (!event.persisted || (chat && chat.busy)) return;
    if (!showing) { againList(); return; }
    if (!chat) return;
    const waits = unsent(chat.person.uid);
    if (waits && !chat.input.value) { chat.input.value = waits.text; grow(chat); }
    const last = chat.log.lastChild;
    const read = await ZC.api.ask('/open', { with: chat.person.uid });
    if (open !== chat || chat.busy || chat.log.lastChild !== last) return;
    if (read.ok || read.error === 'who' || read.error === 'with' || (read.error === 'age' && !chat.closed)) route(false, read);
  });
  // A list that could not be read comes back with the connection, without
  // anybody having to find the button.
  window.addEventListener('online', againList);
  route();
})();
