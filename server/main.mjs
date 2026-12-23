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
import { createMaker } from './cloudflare.mjs';
import { createPhotos } from './photos.mjs';
import { createPayments } from './payments.mjs';
import { COMPANIONS } from './companions.mjs';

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
 * @param {Object} given
 * @param {Function} given.env (name) -> value or undefined
 * @param {string} given.build the commit this was deployed from
 * @param {string[]} given.voices addresses the voice files are under
 * @param {Function} [given.later] keeps the server up for work that goes on after an answer
 * @returns {Function} (request) -> Promise<Response>
 */
export function main({ env, build, voices, later }) {
  const log = function (line) { console.error(line); };
  const url = env('SUPABASE_URL');
  let key = '';
  try { key = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}').default || ''; } catch (err) { log('SUPABASE_SECRET_KEYS is not JSON'); }
  const db = makeDb({ url, key });
  const base = makeBase({ db });
  const bucket = makeStore({ url, key, bucket: 'companion-photos' });
  const cloud = { account: env('CLOUDFLARE_ACCOUNT_ID'), token: env('CLOUDFLARE_AI_TOKEN'), log };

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
          whoIs: base.whoIs, ledger: base, store: bucket, maker: createMaker(cloud), secret, shop, log,
          portraits: {
            list: async function () { return (await bucket.list('portraits')).map(function (n) { return n.replace(/\.\w+$/, ''); }).filter(function (n) { return Object.hasOwn(COMPANIONS, n); }); },
            get: async function (id) {
              const name = (await bucket.list('portraits')).find(function (n) { return n.replace(/\.\w+$/, '') === id; });
              const kept = name && await bucket.get('portraits/' + name);
              return kept ? kept.bytes : null;
            }
          }
        });
      });
      let ready;
      try { ready = await photos; } catch (err) { photos = null; throw err; }
      return ready[name](request);
    };
  };

  return createApp({
    base, db, build, log, later, brain: createBrain(cloud), voiceFile: voicesFrom(voices), shop,
    more: {
      'GET /photos': photo('catalogue'), 'POST /photo': photo('ask'), 'GET /photo': photo('picture'),
      'POST /checkout': shop.checkout, 'POST /billing': shop.billing, 'POST /stripe': shop.webhook
    }
  });
}
