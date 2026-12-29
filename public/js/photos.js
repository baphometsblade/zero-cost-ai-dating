/* ==========================================================================
   Zero Cost AI Dating — companion photos, on the page

   Asking a companion for a photo and showing the one that comes back. What a
   plan includes, how many are left and what exists are all the server's to
   say (server/photos.mjs); this file draws its answers and decides nothing.
   With no server to ask, on a static host or offline, `list` answers null and
   there is nothing to offer.

   ZC.photos:
     list(again)               what there is to ask for, or null
     choose(companion, start)  a dialog of scenes; answers a scene id or null
     ask(companionId, scene, had, sent)  { photo, id } or { problem, lost }
     bubble(photo, name)       the photo as a chat message shows it

   A `photo` is plain data, to be kept with the message it came in. One asked
   for in words is a message like any other: the server reads it, and its reply
   says when there is a photo to choose (server/asks.mjs).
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

  /** The last answer to `list` that was one. */
  let known = null;
  /** The request `list` has out or finished, so a page asks once. */
  let asking = null;

  /** Said of a photo nobody knows the end of. */
  const LOST = 'The answer did not get here, so the photo may still have been made. Ask again: if it was, it does not use another of today\'s.';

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
      const mine = call('/api/photos').then(read).then(function (body) {
        const got = Array.isArray(body.plans) && Array.isArray(body.scenes) ? body : null;
        // One that did not come changes nothing about the last one that did,
        // and is asked for again the next time anybody needs it.
        if (got) known = got;
        else if (asking === mine) asking = null;
        return got;
      });
      asking = mine;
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
    if (error === 'lost') return LOST;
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
   * @param {string} sceneId from `choose`
   * @param {string[]} [had] the photos this chat already has from them, each
   *   `scene + '/' + n`, so the answer is one they have not seen
   * @param {string} [sent] a name for this request. The same one again is
   *   answered with the photo it got the first time, and uses nothing more
   * @param {boolean} [again] whether it has been asked for by that name before
   * @returns {Promise<{photo: Object, id: number, at: string}|{problem: string, plans: string|null, lost: boolean}>}
   *   `id` and `at` are the message it was kept as. `plans` is where to go when a
   *   bigger plan is what is missing. `lost`: nobody can say whether it was made,
   *   and only asking again under the same name will tell
   */
  async function ask(companion, sceneId, had, sent, again) {
    const catalogue = known || await list();
    // Nothing was asked, so nothing is known about one that was asked for before.
    if (!catalogue) return { problem: problemText('lost'), plans: null, lost: true };
    const scene = byId(catalogue.scenes, sceneId);
    // A place that is no longer on the list will not come however often it is asked for.
    if (!scene) return { problem: problemText('failed'), plans: null, lost: false };

    let n = 0;
    while (n < catalogue.takes && (had || []).indexOf(scene.id + '/' + n) !== -1) n += 1;
    // They have seen every one there is of this, so start again from the first.
    if (n === catalogue.takes) n = timesHad(had, scene.id) % catalogue.takes;
    const res = await call('/api/photo', { method: 'POST', body: { companion: companion, scene: scene.id, n: n, sent: sent, again: Boolean(again) }, patience: MAKING_MS });
    const said = await read(res);
    if (!res || !res.ok || !said.url) {
      // 'failed' is a server that could not look, and says nothing about the photo.
      const lost = !said.error || said.error === 'failed';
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

  ZC.photos = { list: list, choose: choose, ask: ask, bubble: bubble, LOST: LOST };
})();
