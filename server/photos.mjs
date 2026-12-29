/* ==========================================================================
   Zero Cost AI Dating — companion photos, decided on the server

   Three requests:

     GET  /api/photos   what there is to ask for, and what this person's plan
                        and today's allowance leave them
     POST /api/photo    ask for one: { companion, scene, n }
     GET  /api/photo    the picture itself, at the address POST handed back

   Nothing a browser says about its own plan is believed. The plan comes from
   `whoIs`, is checked when a photo is asked for and again every time one is
   shown, and is Free whenever it is not one of ours.

   A photo is made once and kept. `n` picks one of a few takes of a scene, so
   the most this app can ever make is companions x scenes x TAKES, and asking
   for one that exists costs nothing to serve. It still counts against the
   person's daily number, because that number is what their plan includes.

   Money can only leave through `maker.make`, and two things stand in front of
   it: the person's own daily number and the whole site's daily neurons, both
   taken by the ledger in one step before the call and given back if it fails.
   People who ask for the same new photo at the same moment wait for the first
   of them, so it is paid for once. That holds within one running copy of the
   server. Two copies could each make it, and both would be counted.

   This file knows no host, no database and no vendor. They are passed in, and
   it uses nothing a browser does not have too, so it runs on any of them.
   ========================================================================== */

import { COMPANIONS } from './companions.mjs';
import { scenePrompt } from './prompts.mjs';
import { TIERS, SHOTS, SCENES, sceneById, tierAllows, tierFor } from './shots.mjs';
import { neuronsFor, microDollars } from './cloudflare.mjs';

/** Photos a person can ask for in a day (UTC), by plan. */
export const PER_DAY = { free: 3, plus: 20, action: 40 };

/**
 * Neurons all photos together may use in a day. Cloudflare's free allowance is
 * 10,000; the rest is chat's, and a margin.
 */
export const SITE_NEURONS_PER_DAY = 6000;

/** How many different takes of one scene are ever made for one companion. */
export const TAKES = 4;

export const SIZE = { width: 768, height: 1024 };

/** The words beside every photo. */
export const LABEL = 'AI-generated';

const BODY_LIMIT = 1024;

/** Longest one request may keep others waiting for a photo: making one takes up to 55 s. */
const TURN_MS = 70000;

const text = new TextEncoder();

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

/** A whole number from 0 to TAKES - 1, or null. */
function takeFrom(value) {
  return Number.isInteger(value) && value >= 0 && value < TAKES ? value : null;
}

/** The same seed for the same photo, so a lost one is remade as it was. */
export async function seedFor(key) {
  const digest = await crypto.subtle.digest('SHA-256', text.encode(key));
  return new DataView(digest).getUint32(0) % 2147483647;
}

/**
 * Make one and keep it for as long as the server runs: it remembers which
 * photos are being made.
 * @param {Object} parts
 * @param {Function} parts.whoIs     (request) -> {id, plan}, or null for nobody
 * @param {Object}   parts.ledger    {spend, refund, usedToday}
 * @param {Object}   parts.store     {ready, has, get, put}
 * @param {Object}   parts.maker     {ready, make}
 * @param {Object}   parts.portraits {list, get}: the first portrait of each companion who has one, as portraitsFrom returns
 * @param {string}   parts.secret    signs photo addresses
 * @param {Object}   [parts.shop]    {mode, offers}, as createPayments returns. Left
 *                                   out, nothing is on sale
 * @param {Function} [parts.log]     (message) -> void
 */
export function createPhotos(parts) {
  const { whoIs, ledger, store, maker, portraits, secret } = parts;
  const shop = parts.shop || { mode: 'off' };
  const selling = shop.mode === 'live';
  const log = parts.log || function () {};
  const ready = Boolean(maker.ready && store.ready && secret);

  const signer = ready && crypto.subtle.importKey(
    'raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

  /** Ties an address to the person it was given to. */
  async function ticket(id, key) {
    const mark = await crypto.subtle.sign('HMAC', await signer, text.encode('photo\n' + id + '\n' + key));
    return Array.from(new Uint8Array(mark), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function ticketFits(id, key, given) {
    if (!/^[0-9a-f]{64}$/.test(given || '')) return false;
    const mark = Uint8Array.from(given.match(/../g), function (pair) { return parseInt(pair, 16); });
    return crypto.subtle.verify('HMAC', await signer, mark, text.encode('photo\n' + id + '\n' + key));
  }

  /** @returns {Promise<{id: string, plan: string, account: boolean}|null>} throws if it cannot be found out */
  async function person(request) {
    const who = await whoIs(request);
    if (!who || !who.id) return null;
    return { id: who.id, account: Boolean(who.account), plan: Object.hasOwn(PER_DAY, who.plan) ? who.plan : 'free' };
  }

  /** Photos being made right now: key -> a promise of how it went. */
  const making = new Map();

  /**
   * Waits for anybody already making this photo, then takes the turn.
   * @param {string} key
   * @returns {Promise<{made?: boolean, status?: number, error?: string, done?: Function}>}
   *   the photo made meanwhile, or why it could not be, or `done`: it is this
   *   request's turn, and it must call that once with how it went
   */
  async function turnAt(key) {
    while (making.has(key)) {
      const went = await making.get(key);
      if (went.made || went.error) return went;
      // The one before never got as far as making it. Somebody else's turn.
    }
    let tell;
    const turn = new Promise(function (resolve) { tell = resolve; });
    const done = function (went) {
      clearTimeout(late);
      // A turn that ran out is not this request's to end any more.
      if (making.get(key) === turn) making.delete(key);
      tell(went);
    };
    // A database call that never answers must not hold a photo up for good.
    const late = setTimeout(function () { done({ made: false }); }, TURN_MS);
    making.set(key, turn);
    return { done };
  }

  /** Runs one of the three, and answers for anything that goes wrong in it. */
  function guarded(name, handler) {
    return async function (request) {
      try {
        return await handler(request);
      } catch (err) {
        log(name + ' failed: ' + (err.why || err.name) + ' ' + err.message);
        return json(503, { error: 'failed' });
      }
    };
  }

  /** GET /api/photos */
  async function catalogue(request) {
    const who = await person(request);
    const plan = who ? who.plan : 'free';
    const used = who && ready ? await ledger.usedToday({ id: who.id, kind: 'photo' }) : 0;
    const offers = shop.offers ? await shop.offers() : {};
    return json(200, {
      ready,
      selling,
      testing: shop.mode === 'test',
      account: Boolean(who && who.account),
      label: LABEL,
      plan,
      left: Math.max(0, PER_DAY[plan] - used),
      takes: TAKES,
      companions: ready ? await portraits.list() : [],
      plans: TIERS.map(function (t) { 
        return { id: t.id, label: t.label, shots: t.shots, perDay: PER_DAY[t.id], offer: offers[t.id] || null };
      }),
      shots: SHOTS.map(function (s) {
        return { id: s.id, label: s.label, about: s.about, plan: tierFor(s.id), open: tierAllows(plan, s.id) };
      }),
      scenes: SCENES.map(function (s) { return { id: s.id, shot: s.shot, label: s.label }; })
    });
  }

  /**
   * Make a photo that has been paid for, and keep it.
   * @returns {Promise<{status: number, error: string}|null>} what went wrong
   */
  async function makeOne(key, prompt, reference, entryId) {
    let made = false;
    try {
      const photo = await maker.make({
        prompt, width: SIZE.width, height: SIZE.height, seed: await seedFor(key), reference
      });
      made = true;
      await store.put(key, photo.bytes, photo.type);
      return null;
    } catch (err) {
      log('making ' + key + ' failed: ' + (err.why || err.name) + ' ' + err.message);
      // Once the model has answered, the neurons are gone whatever happens
      // next: the person gets their photo back, the site does not.
      try {
        await ledger.refund(entryId, { keepCost: made });
      } catch (lost) {
        // Said here and not thrown, so those waiting do not each try to make it.
        log('giving ' + key + ' back failed: ' + lost.name + ' ' + lost.message);
      }
      return err.why === 'used-up' ? { status: 429, error: 'site' } : { status: 503, error: 'failed' };
    }
  }

  /** POST /api/photo */
  async function ask(request) {
    let body;
    try {
      const sent = await request.text();
      if (sent.length > BODY_LIMIT) return json(413, { error: 'size' });
      body = JSON.parse(sent) || {};
    } catch (err) {
      return json(400, { error: 'body' });
    }

    // Three fields off closed lists. Anything else in the body is never read.
    const companion = typeof body.companion === 'string' && Object.hasOwn(COMPANIONS, body.companion) ? body.companion : null;
    const scene = sceneById(body.scene);
    const take = takeFrom(body.n);
    if (!companion || !scene || take === null) return json(400, { error: 'unknown' });

    const who = await person(request);
    if (!who) return json(401, { error: 'who' });
    if (!tierAllows(who.plan, scene.shot)) {
      return json(403, { error: 'plan', needs: tierFor(scene.shot), selling });
    }

    const reference = ready ? await portraits.get(companion) : null;
    if (!reference) return json(503, { error: 'off' });

    const key = companion + '/' + scene.id + '/' + take;
    const perDay = PER_DAY[who.plan];
    let kept = await store.has(key);
    // Nobody waits for a photo they have no room for today.
    if (!kept && making.has(key) && await ledger.usedToday({ id: who.id, kind: 'photo' }) >= perDay) {
      return json(429, { error: 'day', perDay });
    }
    const turn = kept ? { made: true } : await turnAt(key);
    if (turn.error) return json(turn.status, { error: turn.error });
    const went = { made: Boolean(turn.made) };
    let entry;
    try {
      // Looked for again: it may have been kept between the look above and this turn.
      kept = went.made || await store.has(key);
      went.made = kept;
      const neurons = kept ? 0 : neuronsFor({ width: SIZE.width, height: SIZE.height, references: 1 });
      entry = await ledger.spend({
        id: who.id, kind: 'photo', units: 1, cost: neurons, micros: microDollars(neurons),
        personCap: perDay, siteCap: SITE_NEURONS_PER_DAY
      });
      if (!entry.ok) return json(429, { error: entry.why === 'site' ? 'site' : 'day', perDay });
      if (!kept) {
        const problem = await makeOne(key, scenePrompt(companion, scene), reference, entry.entryId);
        if (problem) {
          Object.assign(went, problem);
          return json(problem.status, { error: problem.error });
        }
        went.made = true;
      }
    } finally {
      if (turn.done) turn.done(went);
    }

    return json(200, {
      companion, scene: scene.id, n: take, caption: scene.caption, label: LABEL,
      url: '/api/photo?' + new URLSearchParams({
        c: companion, s: scene.id, n: String(take), t: await ticket(who.id, key)
      }),
      left: entry.left,
      // For app.mjs, which gives it back if the photo cannot be put in the chat.
      entry: entry.entryId
    });
  }

  /** GET /api/photo */
  async function picture(request) {
    const q = new URL(request.url, 'https://local').searchParams;
    const companion = q.get('c') || '';
    const scene = sceneById(q.get('s'));
    const take = /^\d$/.test(q.get('n') || '') ? takeFrom(Number(q.get('n'))) : null;
    if (!Object.hasOwn(COMPANIONS, companion) || !scene || take === null) return json(404, { error: 'unknown' });
    if (!ready) return json(503, { error: 'off' });

    const who = await person(request);
    if (!who) return json(401, { error: 'who' });
    const key = companion + '/' + scene.id + '/' + take;
    if (!await ticketFits(who.id, key, q.get('t'))) return json(404, { error: 'unknown' });
    if (!tierAllows(who.plan, scene.shot)) return json(403, { error: 'plan', needs: tierFor(scene.shot), selling });

    const photo = await store.get(key);
    if (!photo) return json(404, { error: 'gone' });
    return new Response(photo.bytes, {
      headers: {
        'content-type': photo.type,
        // This person's browser may keep it for an hour, and nothing between may.
        'cache-control': 'private, max-age=3600',
        vary: 'Authorization',
        'x-content-type-options': 'nosniff'
      }
    });
  }

  return {
    catalogue: guarded('catalogue', catalogue),
    ask: guarded('ask', ask),
    picture: guarded('picture', picture)
  };
}
