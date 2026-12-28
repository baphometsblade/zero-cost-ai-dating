/* ==========================================================================
   Zero Cost AI Dating — companion photos, on the page

   Asking a companion for a photo and showing the one that comes back. What a
   plan includes, how many are left and what exists are all the server's to
   say (server/photos.mjs); this file draws its answers and decides nothing.
   With no server to ask, on a static host or offline, `list` answers null and
   there is nothing to offer.

   ZC.photos:
     list(again)               what there is to ask for, or null
     wants(text, had, name)    the photo a typed message asks for, or null
     choose(companion, start)  a dialog of scenes; answers a scene id or null
     ask(companionId, scene, had, sent)  { photo, id } or { problem, lost }
     bubble(photo, name)       the photo as a chat message shows it

   A `photo` is plain data, to be kept with the message it came in.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] photos.js needs js/utils.js to be loaded first.');
    return;
  }
  const el = ZC.util.el;

  const PLANS_PAGE = 'plans.html';
  /** A photo is made while the page waits, and is paid for by the time it is given up on. */
  const MAKING_MS = 150000;

  /** The last answer to `list`, kept so `wants` can read it without waiting. */
  let known = null;
  /** The request `list` has out or finished, so a page asks once. */
  let asking = null;

  /**
   * Ask the server. The one place that knows how, so every caller gets null
   * for a server that is not there.
   * @param {string} path under /api/
   * @param {Object} [options] {method, body}
   * @returns {Promise<Response|null>}
   */
  async function call(path, options) {
    if (!ZC.api || typeof ZC.api.call !== 'function') return null;
    try {
      return await ZC.api.call(path, options || {});
    } catch (err) {
      console.warn('[zc] ' + path + ' could not be reached.', err);
      return null;
    }
  }

  /**
   * The JSON in a response, or an empty object: a static host answers any
   * address it does not know with a page.
   * @param {Response|null} res
   * @returns {Promise<Object>}
   */
  async function read(res) {
    try {
      return (res && await res.json()) || {};
    } catch (err) {
      return {};
    }
  }

  /**
   * What there is to ask for, and what this person's plan leaves them.
   * @param {boolean} [again] ask the server again
   * @returns {Promise<Object|null>} the catalogue, or null where there are no photos
   */
  function list(again) {
    if (!asking || again) {
      asking = call('/api/photos').then(read).then(function (body) {
        known = Array.isArray(body.plans) && Array.isArray(body.scenes) ? body : null;
        return known;
      });
    }
    return asking;
  }

  /** The row with this id. */
  function byId(rows, id) {
    return rows.find(function (row) { return row.id === id; }) || null;
  }

  /** When today's allowance comes back, in this person's own clock. */
  function resetTime() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  /** "3 photos". */
  function count(n) {
    return n + (n === 1 ? ' photo' : ' photos');
  }

  /* ------------------------------------------------------------------------
     A typed request
     ------------------------------------------------------------------------ */

  const PICTURE = /\b(photo|picture|pic|selfie|snap|image)s?\b/;
  const REQUEST = /\b(send|show|see|share|take|get|give|want|got|have|another)\b/;
  /** Somebody offering their own, or asking whether the companion likes taking them. */
  const NOT_A_REQUEST = new RegExp([
    /\b(?:i|let me) (?:(?:can|could|will|would|d|just|want|wanna|like|love|to|do) )*(?:send|show|share|give|take)\b/,
    /\b(?:send|show|give) you\b/, /\bof me\b/, /\bdo you take\b/,
    /\byou (?:want|wanna|like|love)\b(?! (?:to )?(?:send|show|share|give)\b)/
  ].map(function (one) { return one.source; }).join('|'));
  const EXPLICIT = /\b(nudes?|naked|topless|shirtless|undress(ed)?|strip(ping)?|lingerie|underwear|panties|bra|thong|bikini|sexy|sexual|sex|porn|nsfw|explicit|boobs?|tits|breasts?|butt|ass|dick|penis|cock|pussy|vagina)\b/;
  /**
   * Everything else a request is made of. A message with any other word in it
   * says something more, and that is for the companion to hear and the server
   * to check: the server is what notices somebody in danger or under 18, and it
   * never sees a message that is dealt with here.
   */
  const ASKING = new Set(('a an the one some any another other more new different again i me you u your yours yourself of in on at from with to for and or ' +
    'can could will would may do did are d want wanna like love let please pls plz just hi hey hello ok okay yes yeah sure thanks thank ' +
    'now today tonight real quick nice cute good lovely beautiful gorgeous full body length head toe whole outfit action shot shots headshot face close up doing out').split(' '));

  /** The words of a message, in small letters. "Café" is "cafe". A number is a word, and so is one in any other alphabet. */
  function wordsOf(message) {
    return message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  }

  /**
   * The photo a typed message asks for. Nothing typed is ever sent on to the
   * image model: this only picks a scene off the list, here on the device.
   * Needs `list` to have answered.
   * @param {string} text a message
   * @param {string[]} [had] photos this chat has had, as `ask` takes them
   * @param {string} [name] who it is to, so that saying their name is not saying something more
   * @returns {{scene: string}|{refuse: string}|null} null for a message that is anything but a request
   */
  function wants(text, had, name) {
    if (!known || !known.ready) return null;
    const words = wordsOf(String(text || ''));
    const said = words.join(' ');
    if (!PICTURE.test(said)) return null;
    const theirs = wordsOf(name || '');
    const plain = words.every(function (word) {
      return ASKING.has(word) || PICTURE.test(word) || REQUEST.test(word) || EXPLICIT.test(word) || theirs.indexOf(word) !== -1 ||
        known.scenes.some(function (scene) { return scene.words.indexOf(word) !== -1; });
    });
    if (!plain || !REQUEST.test(said) || NOT_A_REQUEST.test(said)) return null;
    if (EXPLICIT.test(said)) return { refuse: 'My photos are everyday ones, with clothes on. Pick a place and I\'ll send you one from there.' };

    // The last scene named wins: the list runs from where somebody is to what
    // they are doing, so "surfing at the beach" is surfing.
    const named = known.scenes.filter(function (scene) {
      return scene.words.some(function (word) { return words.indexOf(word) !== -1; });
    }).pop();
    if (named) return { scene: named.id };

    const shot = /\bfull (body|length)\b|\bhead to toe\b|\bwhole (body|outfit)\b/.test(said) ? 'full'
      : /\baction\b/.test(said) ? 'action' : 'head';
    const some = known.scenes.filter(function (scene) { return scene.shot === shot; });
    // The one this chat has seen least, so "another photo" is another photo.
    const seen = function (scene) { return timesHad(had, scene.id); };
    some.sort(function (a, b) { return seen(a) - seen(b); });
    return some.length ? { scene: some[0].id } : null;
  }

  /** How many photos of a scene are in `had`, a list of "scene/n". */
  function timesHad(had, scene) {
    return (had || []).filter(function (one) { return one.indexOf(scene + '/') === 0; }).length;
  }

  /* ------------------------------------------------------------------------
     Choosing one
     ------------------------------------------------------------------------ */

  /** The line under a kind of shot this plan does not include. */
  function lockedLine(shot, catalogue) {
    const plan = byId(catalogue.plans, shot.plan);
    return el('p', { class: 'field-hint' }, [
      'Comes with the ' + plan.label + ' plan' + (catalogue.selling ? '. ' : ', which is not on sale yet. '),
      el('a', { text: 'See the plans', attrs: { href: PLANS_PAGE } })
    ]);
  }

  /** One kind of shot: its scenes to pick from, or what it takes to have them. */
  function shotGroup(shot, catalogue, group, picked) {
    const scenes = catalogue.scenes.filter(function (scene) { return scene.shot === shot.id; });
    return el('fieldset', { class: 'stack stack-sm snap-group', attrs: { disabled: !shot.open } }, [
      el('legend', {}, [
        shot.label,
        shot.open ? null : el('span', { class: 'badge snap-plan', text: byId(catalogue.plans, shot.plan).label })
      ]),
      el('div', { class: 'chip-group' }, scenes.map(function (scene) {
        return el('label', { class: 'chip' + (shot.open ? '' : ' is-disabled') }, [
          el('input', { attrs: { type: 'radio', name: group, value: scene.id, checked: scene.id === picked } }),
          el('span', { text: scene.label })
        ]);
      })),
      shot.open ? null : lockedLine(shot, catalogue)
    ]);
  }

  /**
   * Let somebody pick what a companion's photo is of.
   * @param {{name: string}} companion who is being asked
   * @param {string} [start] the scene to open on
   * @returns {Promise<string|null>} a scene id, or null if they thought better of it
   */
  async function choose(companion, start) {
    const catalogue = await list(true);
    const title = 'Ask ' + companion.name + ' for a photo';
    if (!catalogue || !catalogue.ready) {
      await ZC.ui.modal({
        title: title,
        body: el('p', { text: catalogue ? problemText('off') : problemText('failed') }),
        actions: [{ id: 'ok', label: 'OK', variant: 'primary' }]
      });
      return null;
    }

    const perDay = byId(catalogue.plans, catalogue.plan).perDay;
    const openShots = catalogue.shots.filter(function (shot) { return shot.open; }).map(function (shot) { return shot.id; });
    const open = catalogue.scenes.filter(function (scene) { return openShots.indexOf(scene.shot) !== -1; });
    const picked = (byId(open, start) || open[0]).id;
    const body = el('div', { class: 'stack' }, [
      el('p', {
        class: 'text-muted',
        text: (catalogue.left ? catalogue.left + ' of ' + count(perDay) + ' left today.'
          : 'You have had today\'s ' + count(perDay) + '. More at ' + resetTime() + '.') + ' Every photo is made by AI.'
      }),
      catalogue.shots.map(function (shot) { return shotGroup(shot, catalogue, 'zc-scene', picked); })
    ]);
    const answer = await ZC.ui.modal({
      title: title,
      body: body,
      actions: catalogue.left
        ? [{ id: 'cancel', label: 'Not now' }, { id: 'ask', label: 'Ask for it', variant: 'primary' }]
        : [{ id: 'cancel', label: 'OK', variant: 'primary' }]
    });
    const choice = body.querySelector('input:checked');
    return answer === 'ask' && choice ? choice.value : null;
  }

  /* ------------------------------------------------------------------------
     Asking for one
     ------------------------------------------------------------------------ */

  /**
   * Why there is no photo, in words for the person who asked.
   * @param {string} error what the server called it
   * @param {Object} [said] the rest of its answer
   * @param {Object} [scene] the scene asked for
   * @returns {string}
   */
  function problemText(error, said, scene) {
    // The server knows where it is not offered, so the words are its own.
    if (error === 'where' && said.message) return said.message;
    if (error === 'off') return 'Companion photos are not switched on yet.';
    if (error === 'day') return 'You have had today\'s ' + count(said.perDay) + '. More at ' + resetTime() + '.';
    if (error === 'site') return 'Today\'s photos have all been made, for everyone. More at ' + resetTime() + '.';
    if (error === 'slow') return 'That is more photos than one person usually asks for in a day. More at ' + resetTime() + '.';
    if (error === 'lost') return 'The answer did not get here, so the photo may still have been made. Ask for the same one again: if it was, it does not use another of today\'s.';
    if (error === 'plan') {
      const shot = byId(known.shots, scene.shot);
      return shot.label + ' come with the ' + byId(known.plans, said.needs).label + ' plan' +
        (said.selling ? '.' : ', which is not on sale yet.');
    }
    return 'That photo did not come through. Try again in a moment.';
  }

  /**
   * Ask a companion for a photo. This is what uses one of today's.
   * @param {string} companion their uid
   * @param {string} sceneId from `choose` or `wants`
   * @param {string[]} [had] the photos this chat already has from them, each
   *   `scene + '/' + n`, so the answer is one they have not seen
   * @param {string} [sent] a name for this request. The same one again is
   *   answered with the photo it got the first time, and uses nothing more
   * @returns {Promise<{photo: Object, id: number, at: string}|{problem: string, plans: string|null, lost: boolean}>}
   *   `id` and `at` are the message it was kept as. `plans` is where to go when a
   *   bigger plan is what is missing. `lost`: nobody can say whether it was made
   */
  async function ask(companion, sceneId, had, sent) {
    const catalogue = known || await list();
    const scene = catalogue && byId(catalogue.scenes, sceneId);
    if (!scene) return { problem: problemText('failed'), plans: null, lost: false };

    let n = 0;
    while (n < catalogue.takes && (had || []).indexOf(scene.id + '/' + n) !== -1) n += 1;
    // They have seen every one there is of this, so start again from the first.
    if (n === catalogue.takes) n = timesHad(had, scene.id) % catalogue.takes;
    const res = await call('/api/photo', { method: 'POST', body: { companion: companion, scene: scene.id, n: n, sent: sent }, patience: MAKING_MS });
    const said = await read(res);
    if (!res || !res.ok || !said.url) {
      const lost = !said.error;
      return { problem: problemText(lost ? 'lost' : said.error, said, scene), plans: said.error === 'plan' ? PLANS_PAGE : null, lost: lost };
    }
    return {
      id: said.id, at: said.at,
      photo: {
        companion: said.companion, scene: said.scene, n: said.n, place: scene.label,
        caption: said.caption, label: said.label, url: said.url
      }
    };
  }

  /* ------------------------------------------------------------------------
     Showing one
     ------------------------------------------------------------------------ */

  /** A picture's bytes as an address an <img> can hold. */
  function dataUrl(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  /**
   * A photo as a chat message shows it. The picture is private to the person
   * it was sent to, so it is fetched with their token and not by the <img>.
   * @param {Object} photo what `ask` answered
   * @param {string} name who sent it
   * @returns {HTMLElement}
   */
  function bubble(photo, name) {
    const frame = el('div', { class: 'snap-frame', attrs: { 'aria-busy': 'true' } });

    /** Say what happened where the picture would be. */
    function instead(message, again) {
      frame.setAttribute('aria-busy', 'false');
      frame.replaceChildren(el('p', { class: 'snap-note', text: message }));
      if (again) {
        frame.appendChild(el('button', {
          class: 'btn btn-secondary btn-sm', text: 'Try again', attrs: { type: 'button' }, on: { click: load }
        }));
      }
    }

    async function load() {
      frame.setAttribute('aria-busy', 'true');
      frame.replaceChildren(el('p', { class: 'snap-note', text: 'Photo on its way…' }));
      // The server says how long this browser may keep it. Everything else it
      // answers is asked for afresh.
      const res = await call(photo.url, { cache: 'default' });
      if (res && res.status === 403) {
        instead('This photo comes with a plan you are not on now.', false);
        return;
      }
      try {
        if (!res || !res.ok) throw new Error('answered ' + (res ? res.status : 'nothing'));
        const img = el('img', { attrs: { alt: 'AI-generated photo of ' + name + ': ' + photo.place.toLowerCase(), width: 768, height: 1024 } });
        img.src = await dataUrl(await res.blob());
        await img.decode();
        frame.setAttribute('aria-busy', 'false');
        frame.replaceChildren(img);
      } catch (err) {
        console.warn('[zc] A photo could not be shown.', err);
        instead('This photo could not be loaded.', true);
      }
    }

    load();
    return el('figure', { class: 'snap' }, [
      frame,
      el('figcaption', { class: 'snap-caption' }, [
        el('span', { text: photo.caption }),
        el('span', { class: 'badge', text: photo.label })
      ])
    ]);
  }

  ZC.photos = { list: list, wants: wants, choose: choose, ask: ask, bubble: bubble };
})();
