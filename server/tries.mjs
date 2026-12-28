/* ==========================================================================
   Zero Cost AI Dating — trying faces out before anybody is sent one

     GET /api/try?with=maya-okonkwo&n=0               a first portrait
     GET /api/try?with=maya-okonkwo&n=0&scene=street  a photo made from it

   Every photo of a companion is made from their first portrait, so somebody
   has to look at that portrait, and at a few photos made from it, before a
   visitor sees either. This makes them to be looked at. The one that is
   chosen is saved as public/img/faces/<uid>.jpg and named in PORTRAITS in
   companions.mjs; until then the companion sends no photos. The steps are in
   docs/SERVER.md.

   It is shut unless the database says it is open, and until when, so it shuts
   by itself. While it is open anybody could ask, so what can be asked for is
   as closed as it is for a visitor: a companion, a try and a scene off the
   lists in this folder, and no words of anybody's. Each picture is made once
   and kept, and MOST is all there will ever be.
   ========================================================================== */

import { COMPANIONS } from './companions.mjs';
import { portraitPrompt, scenePrompt } from './prompts.mjs';
import { sceneById } from './shots.mjs';
import { SIZE, LABEL, seedFor } from './photos.mjs';

/** The model takes a picture to work from only when it is under 512 px each way. */
export const FACE = { width: 480, height: 480 };

/** Portraits to choose between, for each companion. */
export const TRIES = 3;

/** Pictures this will ever make, of both kinds. Delete some from the bucket to make room. */
export const MOST = 200;

const FOLDER = 'tries';

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
}

function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(out);
}

/**
 * @param {Object} parts
 * @param {Function} parts.until  () -> when this shuts, as a date in text, or null for never opened
 * @param {Object}   parts.store  {ready, list, get, put}
 * @param {Object}   parts.maker  {ready, make}
 * @param {Function} [parts.now]
 * @param {Function} [parts.log]
 * @returns {Function} (request) -> Promise<Response>
 */
export function createTries(parts) {
  const { until, store, maker } = parts;
  const now = parts.now || Date.now;
  const log = parts.log || function () {};
  /** Being made right now: name -> a promise of the picture. */
  const making = new Map();

  /** One picture, from the bucket or made and put there. */
  function picture(name, ask) {
    if (!making.has(name)) {
      making.set(name, (async function () {
        const kept = await store.get(FOLDER + '/' + name);
        if (kept) return kept;
        // The ones started before this and not kept yet count too. Looked at
        // before the bucket is, so that one kept in between is not missed.
        const ahead = Array.from(making.keys()).indexOf(name);
        if (ahead + (await store.list(FOLDER)).length >= MOST) throw Object.assign(new Error('all ' + MOST + ' are made'), { why: 'full' });
        const made = await maker.make(Object.assign({ seed: await seedFor(FOLDER + '/' + name) }, await ask()));
        await store.put(FOLDER + '/' + name, made.bytes, made.type);
        return made;
      })().finally(function () { making.delete(name); }));
    }
    return making.get(name);
  }

  function face(uid, n) {
    return picture(uid + '.' + n, async function () { return Object.assign({ prompt: portraitPrompt(uid) }, FACE); });
  }

  return async function handle(request) {
    // A date that cannot be read is NaN, which is later than nothing.
    if (!(Date.parse(await until() || '') > now())) return json(404, { error: 'path' });

    const q = new URL(request.url, 'https://local').searchParams;
    const uid = q.get('with') || '';
    const n = /^\d$/.test(q.get('n') || '0') ? Number(q.get('n')) : TRIES;
    const scene = q.has('scene') ? sceneById(q.get('scene')) : null;
    if (!Object.hasOwn(COMPANIONS, uid) || n >= TRIES || (q.has('scene') && !scene)) return json(400, { error: 'unknown' });
    if (!maker.ready || !store.ready) return json(503, { error: 'off' });

    try {
      const made = scene
        ? await picture(uid + '.' + n + '.' + scene.id, async function () {
          return Object.assign({ prompt: scenePrompt(uid, scene), reference: (await face(uid, n)).bytes }, SIZE);
        })
        : await face(uid, n);
      return json(200, { with: uid, n, scene: scene ? scene.id : null, label: LABEL, type: made.type, image: base64(made.bytes) });
    } catch (err) {
      log('trying ' + uid + ' failed: ' + (err.why || err.name) + ' ' + err.message);
      return json(err.why === 'used-up' || err.why === 'full' ? 429 : 503, { error: err.why || 'failed' });
    }
  };
}
