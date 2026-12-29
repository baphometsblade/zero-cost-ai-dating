/* ==========================================================================
   Zero Cost AI Dating — the whole site on this computer

     npm run dev            http://localhost:5000, pages and server together

   The real server code with the database kept in memory, so it starts empty
   and forgets everything when it stops. Replies are the simple ones: there is
   no key here for a language model. The owner code is OWNER-OWNER-OWNER-OWNER.

   The browser suite uses devApi() as well, so what it tests is the code that
   is deployed. Nothing in this folder is deployed.
   ========================================================================== */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app.mjs';
import { makeBase, sha256 } from '../base.mjs';
import { createPhotos } from '../photos.mjs';
import { createPayments } from '../payments.mjs';
import { memoryDb } from './memory-db.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8'
};

/**
 * The server as it is deployed, with an empty database in memory.
 * @param {{now?: Function, random?: Function, parts?: Object, photos?: Object}} [options] `parts` go to
 *   createApp, and `photos` to createPhotos: something to make them with, and somewhere to keep them
 * @returns {Promise<{handle: Function, db: Object, base: Object}>}
 */
export async function devApi(options = {}) {
  const db = memoryDb(options);
  const base = makeBase({ db });
  db.tables.settings.set('owner_code', { hash: await sha256('owner:' + 'OWNER'.repeat(4)) });
  const voiceFile = async function (uid) {
    try { return JSON.parse(await fs.readFile(path.join(PUBLIC, 'data', 'voices', path.basename(uid) + '.json'), 'utf8')); } catch (err) { return null; }
  };
  const shop = createPayments({ whoIs: base.whoIs, setPlan: base.setPlan, customer: base.customer, setCustomer: base.setCustomer, settings: {}, site: 'http://localhost', log: console.error });
  // No key, so no photos: the catalogue says so, and the chat hides its button.
  const photos = createPhotos(Object.assign({ whoIs: base.whoIs, ledger: base, shop, store: { ready: false }, maker: { ready: false }, portraits: {}, secret: '' }, options.photos));
  const handle = createApp(Object.assign({
    base, db, shop, brain: { ready: false }, voiceFile, now: options.now, random: options.random,
    photosOf: async function (uid) { return Boolean(options.photos) && (await options.photos.portraits.list()).includes(uid); },
    more: { 'GET /photos': photos.catalogue, 'POST /photo': photos.ask, 'GET /photo': photos.picture, 'POST /checkout': shop.checkout, 'POST /billing': shop.billing }
  }, options.parts));
  return { handle, db, base };
}

/** One /api request, from Node's shape to the server's and back. */
export async function answer(handle, req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
  headers['x-forwarded-for'] = headers['x-forwarded-for'] || '127.0.0.1';
  const said = await handle(new Request('http://localhost' + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
  res.writeHead(said.status, Object.fromEntries(said.headers));
  res.end(Buffer.from(await said.arrayBuffer()));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { handle } = await devApi();
  const port = Number(process.env.PORT) || 5000;
  http.createServer(async function (req, res) {
    try {
      if (/^\/api(\/|\?|$)/.test(req.url)) { await answer(handle, req, res); return; }
      const asked = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = path.join(PUBLIC, path.normalize(asked.endsWith('/') ? asked + 'index.html' : asked));
      const body = file.startsWith(PUBLIC + path.sep) ? await fs.readFile(file).catch(function () { return null; }) : null;
      // A missing file is answered with 404.html, so it is typed as a page. path.extname('.html') is '',
      // which sent it as a file to download.
      res.writeHead(body ? 200 : 404, { 'content-type': (body ? TYPES[path.extname(file)] : TYPES['.html']) || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body || await fs.readFile(path.join(PUBLIC, '404.html')));
    } catch (err) {
      console.error(err);
      res.writeHead(500);
      res.end();
    }
  }).listen(port, function () { console.log('http://localhost:' + port); });
}
