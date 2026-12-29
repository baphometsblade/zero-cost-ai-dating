/* ==========================================================================
   Zero Cost AI Dating — the server, put together

   Everything else in this folder is handed what it needs. This is the one
   place that reads the environment and picks the real parts: the Supabase
   database and bucket, and Cloudflare for replies and photos.

   Deployed as one Supabase Edge Function by supabase/functions/api/index.ts,
   which imports this file from this repository at a named commit, so what is
   running is always exactly what is written here. See docs/SERVER.md.

   Settings, all optional but the first two, which Supabase sets by itself:
     SUPABASE_URL, SUPABASE_SECRET_KEYS
     CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_AI_TOKEN   replies and photos by AI
     STRIPE_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PLUS, STRIPE_PRICE_ACTION,
     STRIPE_TEST_CODE, STRIPE_LIVE                selling: see payments.mjs
   ========================================================================== */

import { makeDb, makeStore, makeBase } from './base.mjs';
import { createApp } from './app.mjs';
import { createBrain } from './brain.mjs';
import { createMaker, typeOf } from './cloudflare.mjs';
import { createPhotos } from './photos.mjs';
import { createTries } from './tries.mjs';
import { createPayments } from './payments.mjs';
import { COMPANIONS, PORTRAITS } from './companions.mjs';

/** Where people are sent back to after paying. */
const SITE = 'https://zero-cost-ai-dating.vercel.app';

/** The written voices, from the site and, failing that, from the repository. */
export function voicesFrom(places, get = fetch) {
  const kept = new Map();
  return async function (uid) {
    if (!Object.hasOwn(COMPANIONS, uid)) return null;
    if (kept.has(uid)) return kept.get(uid);
    for (const place of places) {
      try {
        const res = await get(place + uid + '.json', { signal: AbortSignal.timeout(6000) });
        const voice = res.ok ? await res.json() : null;
        if (voice && voice.uid === uid) { kept.set(uid, voice); return voice; }
      } catch (err) { /* the next place */ }
    }
    throw new Error('no voice for ' + uid + ' could be fetched');
  };
}

/**
 * The first portraits, from the same two places. The list is the one in this
 * build: a face is on the site only once somebody has looked at it.
 */
export function portraitsFrom(places, uids = PORTRAITS, get = fetch) {
  const kept = new Map();
  return {
    list: async function () { return uids.slice(); },
    get: async function (uid) {
      if (!uids.includes(uid)) return null;
      if (kept.has(uid)) return kept.get(uid);
      for (const place of places) {
        try {
          const res = await get(place + uid + '.jpg', { signal: AbortSignal.timeout(6000) });
          const bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array(0);
          if (typeOf(bytes)) { kept.set(uid, bytes); return bytes; }
        } catch (err) { /* the next place */ }
      }
      throw new Error('no portrait of ' + uid + ' could be fetched');
    }
  };
}

/**
 * @param {Object} given
 * @param {Function} given.env (name) -> value or undefined
 * @param {string} given.build the commit this was deployed from
 * @param {string[]} given.voices addresses the voice files are under
 * @param {string[]} given.faces addresses the first portraits are under
 * @param {Function} [given.later] keeps the server up for work that goes on after an answer
 * @returns {Function} (request) -> Promise<Response>
 */
export function main({ env, build, voices, faces, later }) {
  const log = function (line) { console.error(line); };
  const url = env('SUPABASE_URL');
  let key = '';
  try { key = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}').default || ''; } catch (err) { log('SUPABASE_SECRET_KEYS is not JSON'); }
  const db = makeDb({ url, key });
  const base = makeBase({ db });
  const bucket = makeStore({ url, key, bucket: 'companion-photos' });
  const cloud = { account: env('CLOUDFLARE_ACCOUNT_ID'), token: env('CLOUDFLARE_AI_TOKEN'), log };
  const maker = createMaker(cloud);

  const shop = createPayments({
    whoIs: base.whoIs, setPlan: base.setPlan, customer: base.customer, setCustomer: base.setCustomer, site: SITE, log,
    settings: {
      key: env('STRIPE_KEY'), webhookSecret: env('STRIPE_WEBHOOK_SECRET'),
      plus: env('STRIPE_PRICE_PLUS'), action: env('STRIPE_PRICE_ACTION'),
      live: env('STRIPE_LIVE'), testCode: env('STRIPE_TEST_CODE')
    }
  });

  // The secret that signs photo addresses is in the database, so photos are
  // put together on the first request that wants one, and once: photos.mjs
  // remembers which are being made, so that nobody pays for the same one twice.
  let photos = null;
  const photo = function (name) {
    return async function (request) {
      photos = photos || db.rpc('get_setting', { p_key: 'photo_secret' }).then(function (secret) {
        return createPhotos({
          whoIs: base.whoIs, ledger: base, store: bucket, maker, secret, shop, log, portraits: portraitsFrom(faces)
        });
      });
      let ready;
      try { ready = await photos; } catch (err) { photos = null; throw err; }
      return ready[name](request);
    };
  };

  const tries = createTries({ until: function () { return db.rpc('get_setting', { p_key: 'tries_until' }); }, store: bucket, maker, log });

  return createApp({
    base, db, build, log, later, brain: createBrain(cloud), voiceFile: voicesFrom(voices), shop,
    photosOf: async function (uid) { return maker.ready && bucket.ready && PORTRAITS.includes(uid); },
    more: {
      'GET /photos': photo('catalogue'), 'POST /photo': photo('ask'), 'GET /photo': photo('picture'), 'GET /try': tries,
      'POST /checkout': shop.checkout, 'POST /billing': shop.billing, 'POST /stripe': shop.webhook
    }
  });
}
