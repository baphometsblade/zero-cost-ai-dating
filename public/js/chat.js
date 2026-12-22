/* ==========================================================================
   Zero Cost AI Dating — chatting with a companion

   chat.html lists this visitor's conversations, and chat.html?with=<uid> opens
   one. The server decides everything that matters: who somebody is, what is
   left of the day, what is remembered, what a date says next. This draws it.

   What it is careful about:
     - somebody new sees that this is an AI character before the first tap, and
       the badge stays beside the name for as long as the chat is open
     - a message that could not be sent goes back in the box, never away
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

  /** The open conversation, or null. A reply that lands after another was opened is dropped. */
  let open = null;
  /** The ones this visitor made, by uid. */
  let made = null;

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

  /** A companion by uid: one of ours, or one this visitor made. Null for neither. */
  async function who(uid) {
    if (!/^made-/.test(uid)) return shell.person(uid);
    if (!made) {
      const said = ZC.api.known() ? await ZC.api.ask('/companions') : { ok: false };
      if (!said.ok) return null;
      made = {};
      said.made.forEach(function (one) { made[one.uid] = fromSpec(one); });
    }
    return made[uid] || null;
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

  async function drawList(said) {
    if (!said.ok) {
      listBox.replaceChildren();
      listEmpty.replaceChildren(el('p', { text: ZC.api.why(said) }));
      listEmpty.classList.remove('hidden');
      return;
    }
    const rows = [];
    for (const chat of said.chats) {
      const person = await who(chat.with).catch(function () { return null; });
      if (!person) continue;
      const mine = open && open.person.uid === chat.with;
      const last = (chat.lastWho === 'you' ? 'You: ' : '') + String(chat.last || '').replace(/\s+/g, ' ');
      const row = el('a', {
        class: 'match-row ' + tint(person) + (mine ? ' is-active' : ''),
        attrs: { href: '?with=' + encodeURIComponent(chat.with), 'aria-current': mine ? 'true' : null },
        on: { click: function (event) {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
          event.preventDefault();
          window.history.pushState(null, '', '?with=' + encodeURIComponent(chat.with));
          route();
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
    listBox.replaceChildren.apply(listBox, rows);
    listEmpty.classList.toggle('hidden', rows.length > 0);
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

  /** The crisis lines, big enough to press. The words above them come from the server. */
  function helpLinks() {
    return el('div', { class: 'row' }, [
      el('a', { class: 'btn btn-secondary btn-sm', text: 'Find a crisis line near you', attrs: { href: 'https://findahelpline.com', target: '_blank', rel: 'noopener noreferrer' } }),
      el('a', { class: 'btn btn-ghost btn-sm', text: 'How we handle this', attrs: { href: 'safety.html' } })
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
      const crisis = m.meta && m.meta.card === 'crisis';
      return el('div', { class: crisis ? 'chat-help' : 'chat-note' }, [
        el('p', { text: m.body }),
        crisis ? helpLinks() : null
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
      mine ? el('span', { class: 'msg-time', text: ZC.util.fmtTime(m.at) }) : tools(chat, m)
    ]);
  }

  /** Put messages at the end, with a line where the day changes. */
  function add(chat, messages) {
    messages.forEach(function (m) {
      const day = new Date(m.at).toDateString();
      if (day !== chat.lastDay) {
        chat.log.appendChild(el('span', { class: 'chat-day', text: day === new Date().toDateString() ? 'Today' : shell.day(m.at) }));
        chat.lastDay = day;
      }
      chat.log.appendChild(bubble(chat, m));
      if (m.kind === 'photo' && m.meta) chat.had.push(m.meta.scene + '/' + m.meta.n);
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

  function toEnd(chat) { chat.log.scrollTop = chat.log.scrollHeight; }

  /* ------------------------------------------------------------------------
     The strip under the messages: what to press next, and what is left
     ------------------------------------------------------------------------ */

  function chips(chat, items, act) {
    chat.chips.replaceChildren.apply(chat.chips, items.map(function (item, i) {
      return el('button', { class: 'icebreaker', text: item, attrs: { type: 'button' }, on: { click: function () { act(item, i); } } });
    }));
    chat.chips.classList.toggle('hidden', items.length === 0);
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

  /** The day's messages are gone, or a plan does not have something. */
  function refused(chat, said) {
    if (said.error === 'age') { closeForAge(chat, said.mayCorrect); return; }
    if (said.error === 'day') {
      drawLeft(chat, 0);
      chat.log.appendChild(el('div', { class: 'chat-note' }, [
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
  }

  /* ------------------------------------------------------------------------
     Sending
     ------------------------------------------------------------------------ */

  function waiting(chat) {
    return el('div', { class: 'msg msg-them', dataset: { waiting: '' } }, [
      el('div', { class: 'msg-text typing', attrs: { role: 'img', 'aria-label': chat.person.name + '\'s reply is being written by AI' } }, [el('i'), el('i'), el('i')])
    ]);
  }

  async function send(chat, text) {
    const words = text.trim();
    if (!words || chat.busy || chat.closed) return;
    chat.busy = true;
    say(chat, '');
    chips(chat, []);
    const pending = el('div', { class: 'msg msg-me is-pending' }, [el('div', { class: 'msg-text', text: words, attrs: { dir: 'auto' } })]);
    const dots = waiting(chat);
    chat.log.append(pending, dots);
    toEnd(chat);

    // A reply that needs no model is back before the eye has moved. Half a
    // second leaves time to see your own message land first.
    const both = await Promise.all([ZC.api.ask('/chat', { with: chat.person.uid, text: words }), ZC.util.sleep(500)]);
    const said = both[0];
    chat.busy = false;
    if (open !== chat) return;
    pending.remove();
    dots.remove();
    if (!said.ok) {
      if (!chat.input.value) { chat.input.value = words; grow(chat); }
      refused(chat, said);
      drawChips(chat);
      return;
    }
    chat.turns += 1;
    add(chat, said.messages);
    drawLeft(chat, said.left === undefined && said.me ? said.me.left : said.left);
    drawChips(chat);
    const learned = said.remembered || [];
    if (learned.length) {
      say(chat, chat.person.name + ' will remember: ' + learned.join('; ') + '.');
      chat.memories = null;
    }
    if (said.bonus) {
      ZC.ui.toast('Your friend\'s invitation gave you both ' + said.bonus.messages + ' extra messages a day for ' + said.bonus.days + ' days.', 'success');
    }
    const reply = said.messages[said.messages.length - 1];
    if (aloud() && reply.kind === 'chat') readAloud(chat.person, reply.body);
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
  }

  async function dateCall(chat, body) {
    if (chat.busy) return;
    chat.busy = true;
    say(chat, '');
    chips(chat, []);
    const said = await ZC.api.ask('/date', Object.assign({ with: chat.person.uid }, body));
    chat.busy = false;
    if (open !== chat) return;
    if (said.ok) {
      follow(chat, said.messages, said.scene);
      add(chat, said.messages);
      if (said.left !== undefined) drawLeft(chat, said.left);
      if (said.remembered && said.remembered.length) say(chat, chat.person.name + ' will remember that ' + said.remembered[0] + '.');
      chat.turns += 1;
    } else {
      refused(chat, said);
    }
    drawChips(chat);
  }

  function step(chat, option) { return dateCall(chat, { option: option }); }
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

  async function askPhoto(chat, start) {
    if (chat.busy) return;
    const scene = await ZC.photos.choose(chat.person, start);
    if (!scene || open !== chat || chat.busy) return;
    chat.busy = true;
    const dots = waiting(chat);
    chat.log.appendChild(dots);
    toEnd(chat);
    say(chat, 'Making the photo. This can take half a minute.');
    const got = await ZC.photos.ask(chat.person.uid, scene, chat.had);
    chat.busy = false;
    if (open !== chat) return;
    dots.remove();
    say(chat, '');
    if (got.photo) {
      add(chat, [{ who: 'them', kind: 'photo', body: got.photo.caption, meta: got.photo, at: new Date().toISOString() }]);
    } else {
      chat.log.appendChild(el('div', { class: 'chat-note' }, [
        el('p', { text: got.problem }),
        got.plans ? el('a', { class: 'btn btn-secondary btn-sm', text: 'See the plans', attrs: { href: got.plans } }) : null
      ]));
      toEnd(chat);
    }
  }

  /** What was typed: a photo asked for in words, or something said. */
  function submit(chat) {
    const text = chat.input.value;
    if (!text.trim() || chat.busy) return;
    const wants = chat.photos ? ZC.photos.wants(text, chat.had) : null;
    chat.input.value = '';
    grow(chat);
    if (wants && wants.refuse) say(chat, wants.refuse);
    else if (wants) askPhoto(chat, wants.scene);
    else send(chat, text);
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
    const rows = el('ul', { class: 'plain-list memory-list' });
    const none = el('p', { class: 'text-muted', text: 'Nothing yet. Tell ' + name + ' something about yourself, or type "remember that" and the thing to keep.' });

    function draw() {
      rows.replaceChildren.apply(rows, chat.memories.map(function (m) {
        const input = el('input', { class: 'input', attrs: { type: 'text', value: m.fact, maxlength: 200, 'aria-label': 'What ' + name + ' remembers' } });
        const save = el('button', {
          class: 'btn btn-secondary btn-sm', text: 'Save', attrs: { type: 'button', disabled: true },
          on: { click: async function () {
            const said = await ZC.api.ask('/memory', { with: chat.person.uid, id: m.id, fact: input.value });
            if (!said.ok) { ZC.ui.toast(said.error === 'fact' ? 'That cannot be kept as a memory.' : ZC.api.why(said), 'error'); return; }
            m.fact = said.memory.fact;
            input.value = m.fact;
            save.disabled = true;
          } }
        });
        input.addEventListener('input', function () { save.disabled = input.value.trim() === m.fact; });
        const forget = el('button', {
          class: 'btn btn-ghost btn-sm', text: 'Forget', attrs: { type: 'button', 'aria-label': 'Forget: ' + m.fact },
          on: { click: async function () {
            const said = await ZC.api.ask('/memory', { with: chat.person.uid, id: m.id, fact: null });
            if (!said.ok && said.status !== 404) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
            chat.memories = chat.memories.filter(function (one) { return one !== m; });
            draw();
          } }
        });
        return el('li', { class: 'memory' }, [input, save, forget]);
      }));
      none.classList.toggle('hidden', chat.memories.length > 0);
    }
    draw();
    await ZC.ui.modal({
      title: 'What ' + name + ' remembers',
      body: el('div', { class: 'stack' }, [
        el('p', { class: 'field-hint', text: 'Only ' + name + ' uses these. Health, faith, politics, money and passwords are never kept.' }), none, rows
      ]),
      actions: [{ id: 'done', label: 'Done', variant: 'primary' }]
    });
  }

  async function report(chat, m) {
    const pick = el('select', { class: 'select', attrs: { id: 'report-reason' } }, REASONS.map(function (r) {
      return el('option', { text: r[1], attrs: { value: r[0] } });
    }));
    const more = el('textarea', { class: 'textarea', attrs: { id: 'report-more', maxlength: 500, rows: 3 } });
    const answer = await ZC.ui.modal({
      title: m ? 'Report this message' : 'Report ' + chat.person.name,
      body: el('div', { class: 'stack' }, [
        m ? el('blockquote', { class: 'report-quote', text: m.body }) : null,
        el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'What is wrong with it?', attrs: { for: 'report-reason' } }), pick]),
        el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Anything to add? (optional)', attrs: { for: 'report-more' } }), more]),
        el('p', { class: 'field-hint', text: m ? 'The site owner is shown this message and what you write here, and nothing else from your chat.' : 'The site owner is shown what you write here, and nothing from your chat.' })
      ]),
      actions: [{ id: 'cancel', label: 'Cancel' }, { id: 'send', label: 'Send report', variant: 'primary' }]
    });
    if (answer !== 'send') return;
    const said = await ZC.api.ask('/report', { with: chat.person.uid, message: m ? m.id : null, reason: pick.value, details: more.value });
    ZC.ui.toast(said.ok ? 'Report sent. Thank you.' : said.error === 'report' ? 'That report could not be filed. You may have sent several today.' : ZC.api.why(said), said.ok ? 'success' : 'error');
  }

  async function clear(chat) {
    const sure = await ZC.ui.confirm('This deletes every message with ' + chat.person.name + ' and everything ' + chat.person.name + ' remembers about you. It cannot be undone.',
      { title: 'Clear this chat?', confirmLabel: 'Clear it', variant: 'danger' });
    if (!sure) return;
    const said = await ZC.api.ask('/forget', { with: chat.person.uid });
    if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
    window.history.replaceState(null, '', 'chat.html');
    route();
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

  function head(person, chat) {
    return el('div', { class: 'chat-head' }, [
      el('a', { class: 'chat-back', text: '‹', attrs: { href: 'chat.html', 'aria-label': 'All chats' }, on: { click: function (event) {
        event.preventDefault();
        window.history.pushState(null, '', 'chat.html');
        route();
      } } }),
      el('div', { class: 'chat-peer' }, [
        shell.face(person),
        el('div', { class: 'chat-who' }, [el('h2', { class: 'chat-name', text: person.name, attrs: { id: 'chat-name', tabindex: -1 } }), shell.label()])
      ]),
      chat ? el('button', { class: 'btn btn-ghost btn-sm chat-menu', text: 'More', attrs: { type: 'button', 'aria-haspopup': 'dialog' }, on: { click: function () { menu(chat); } } }) : null
    ]);
  }

  /** Nobody may chat who has said they are under 18. One slip can be corrected. */
  function closeForAge(chat, mayCorrect) {
    chat.closed = true;
    chat.form.classList.add('hidden');
    drawChips(chat);
    say(chat, '');
    chat.log.replaceChildren(ageCard(mayCorrect));
  }

  function ageCard(mayCorrect) {
    return el('div', { class: 'chat-help' }, [
      el('h3', { text: 'Companions are for adults' }),
      el('p', { text: 'You said you are under 18, so the chats are closed on this browser.' }),
      mayCorrect ? el('button', {
        class: 'btn btn-secondary', text: 'I typed that wrong. I\'m 18 or over', attrs: { type: 'button' },
        on: { click: async function () {
          const said = await ZC.api.ask('/adult', { adult: true });
          if (said.ok) route();
          else ZC.ui.toast(ZC.api.why(said), 'error');
        } }
      }) : null,
      el('p', { class: 'field-hint', text: 'If you want somebody to talk to, findahelpline.com lists crisis lines by country.' })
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

  /** The one-line truth about who is writing the replies today. */
  function modeLine(me) {
    return me.chat === 'ai' ? null : el('span', { text: 'Simple scripted replies for now' });
  }

  async function show(uid, text) {
    open = null;
    main.dataset.open = 'yes';
    const person = await who(uid).catch(function () { return null; });
    if (!person) {
      pane.className = 'chat';
      pane.replaceChildren(el('div', { class: 'empty' }, [
        el('h2', { text: 'Nobody here by that name' }),
        el('a', { class: 'btn btn-primary', text: 'See all the companions', attrs: { href: 'companions.html' } })
      ]));
      return;
    }
    document.title = person.name + ' · Zero Cost AI Dating';
    if (!ZC.api.known()) { meet(person, text); return; }

    const chat = { person: person, had: [], scenes: [], busy: false, closed: false, lastDay: '', turns: 0, scene: null, asked: null };
    chat.log = el('div', { class: 'chat-log', attrs: { role: 'log', 'aria-label': 'Conversation with ' + person.name, tabindex: 0 } });
    chat.chips = el('div', { class: 'chat-chips hidden' });
    chat.status = el('p', { class: 'chat-status', attrs: { role: 'status' } });
    chat.left = el('span', {});
    chat.input = el('textarea', {
      class: 'chat-input', attrs: { rows: 1, maxlength: 800, dir: 'auto', 'aria-label': 'Message ' + person.name, placeholder: 'Message ' + person.name },
      on: {
        input: function () { grow(chat); },
        keydown: function (event) {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          submit(chat);
        }
      }
    });
    chat.photo = el('button', { class: 'chat-extra hidden', text: '📷', attrs: { type: 'button', title: 'Ask for a photo', 'aria-label': 'Ask ' + person.name + ' for a photo' }, on: { click: function () { askPhoto(chat); } } });
    chat.form = el('form', { class: 'chat-form', on: { submit: function (event) { event.preventDefault(); submit(chat); } } }, [
      el('button', { class: 'chat-extra', text: '🌙', attrs: { type: 'button', title: 'Go on a date', 'aria-label': 'Go on a date with ' + person.name }, on: { click: function () { chooseDate(chat); } } }),
      chat.photo, chat.input,
      el('button', { class: 'chat-send', text: '➤', attrs: { type: 'submit', 'aria-label': 'Send' } })
    ]);
    chat.foot = el('p', { class: 'chat-foot' }, [chat.left]);
    shellFor(person, [head(person, chat), chat.log, chat.chips, chat.status, chat.form, chat.foot]);
    chat.log.appendChild(ZC.ui.skeleton(3, 'skeleton-text'));
    open = chat;

    const said = await ZC.api.ask('/open', { with: uid });
    if (open !== chat) return;
    chat.log.replaceChildren();
    if (said.error === 'age') { chat.me = {}; closeForAge(chat, said.mayCorrect); return; }
    if (said.error === 'who') { meet(person, text); return; }
    if (!said.ok) {
      chat.form.classList.add('hidden');
      chat.log.appendChild(el('div', { class: 'empty' }, [
        el('p', { text: ZC.api.why(said) }),
        el('button', { class: 'btn btn-primary', text: 'Try again', attrs: { type: 'button' }, on: { click: function () { show(uid, text); } } })
      ]));
      return;
    }
    chat.me = said.me;
    chat.dates = said.dates;
    chat.memories = said.thread.memories;
    chat.turns = said.thread.turns;
    const line = modeLine(said.me);
    if (line) chat.foot.prepend(line);

    // Photos are asked for before the messages are drawn, because one of them
    // may be a photo, and its place is named in the same list.
    const catalogue = ZC.photos ? await ZC.photos.list().catch(function () { return null; }) : null;
    if (open !== chat) return;
    chat.scenes = catalogue ? catalogue.scenes : [];
    chat.photos = Boolean(catalogue && catalogue.ready && (catalogue.companions || []).indexOf(uid) !== -1);
    chat.photo.classList.toggle('hidden', !chat.photos);

    earlier(chat, said.thread.messages);
    follow(chat, said.thread.messages, said.thread.scene);
    add(chat, said.thread.messages);
    drawLeft(chat);
    drawChips(chat);
    shell.chats(true).then(function (list) { if (list.ok) drawList(list); });
    if (text) send(chat, text);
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
        said.messages.forEach(function (m) { box.appendChild(bubble(chat, m)); });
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
   * page. Used once, and taken out of the address so a reload does not say it
   * again.
   */
  async function handedOver(uid) {
    const pick = Number(ZC.util.qs('say'));
    if (pick) {
      window.history.replaceState(null, '', '?with=' + encodeURIComponent(uid));
      const person = await who(uid).catch(function () { return null; });
      return (person && person.starters[pick - 1]) || '';
    }
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(SAY_KEY) || 'null');
      window.sessionStorage.removeItem(SAY_KEY);
      return kept && kept.uid === uid && typeof kept.text === 'string' ? kept.text.slice(0, 800) : '';
    } catch (err) { return ''; }
  }

  async function route() {
    if (speech) speech.cancel();
    const uid = ZC.util.qs('with');
    const list = shell.chats(true);
    if (uid) {
      const text = await handedOver(uid);
      await show(uid, text);
    } else {
      open = null;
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
      pane.replaceChildren(ageCard(said.mayCorrect));
    }
    if (!open || !said.ok) drawList(said.error === 'age' ? { ok: true, chats: [] } : said);
  }

  window.addEventListener('popstate', route);
  window.addEventListener('pagehide', function () { if (speech) speech.cancel(); });
  route();
})();
