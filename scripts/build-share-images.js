#!/usr/bin/env node
/* ==========================================================================
   Zero Cost AI Dating — the pictures a shared link shows

     public/img/share/<uid>.jpg         1200x630, one for each companion
     public/img/share/companions.jpg    1200x630, for every other page

     E2E_PLAYWRIGHT=/path/to/node_modules/playwright node scripts/build-share-images.js [uid…]

   Drawn from what is already in the repository: the portraits, the names and
   lines in public/data/companions.json, the colours in public/css/people.css
   and the site's own typeface. Playwright renders them, looked up as
   scripts/build-og-image.js looks it up, and is not a dependency.

   JPEG, because these are for link previews alone and a PNG of the same
   gradient is four times the size. Hosts serve them as immutable for a year,
   so one that must change for people who have seen it needs a new name.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const OUT = path.join(PUBLIC, 'img', 'share');
const read = function (file) { return fs.readFileSync(path.join(PUBLIC, file)); };
const esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); };
const drawn = function (uid) { return 'data:image/svg+xml;base64,' + read('img/people/' + uid + '-cut.svg').toString('base64'); };

const STYLE = '@font-face{font-family:G;font-weight:400 900;src:url(data:font/woff2;base64,' + read('fonts/gabarito-latin.woff2').toString('base64') + ')}' +
  read('css/people.css') +
  '*{margin:0;box-sizing:border-box}body{width:1200px;height:630px;overflow:hidden;font-family:G;color:var(--of-ink,#22181a);position:relative}' +
  '.one{background:linear-gradient(135deg,var(--of-a),var(--of-b))}' +
  '.one img{position:absolute;right:30px;bottom:0;height:610px}' +
  '.one main{position:absolute;left:72px;top:0;bottom:0;width:620px;display:flex;flex-direction:column;justify-content:center;gap:22px}' +
  '.tag{align-self:flex-start;padding:8px 20px;border:3px solid currentColor;border-radius:99px;font-size:26px;font-weight:600}' +
  'h1{font-size:124px;line-height:.95;font-weight:800;letter-spacing:-.02em}p{font-size:40px;line-height:1.25;font-weight:500;text-wrap:balance}' +
  '.site{font-size:26px;font-weight:600}' +
  '.all{background:#fff6f3}.all h1{position:absolute;left:72px;top:58px;width:1060px;font-size:82px;line-height:1.02;text-wrap:balance}' +
  '.all .site{position:absolute;left:72px;top:252px;font-size:32px;font-weight:500}' +
  '.row{position:absolute;left:0;right:0;bottom:0;height:300px;display:grid;grid-template-columns:repeat(5,1fr)}' +
  '.row div{background:linear-gradient(160deg,var(--of-a),var(--of-b));position:relative;overflow:hidden}' +
  '.row img{position:absolute;left:50%;top:14px;height:340px;transform:translateX(-50%)}';

const page = function (cls, inside) { return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + STYLE + '</style></head><body class="' + cls + '">' + inside + '</body></html>'; };

function one(who) {
  return page('one of-' + who.uid, '<img src="' + drawn(who.uid) + '"><main><span class="tag">AI companion</span><h1>' + esc(who.name) + '</h1><p>' + esc(who.tagline) + '</p>' +
    '<span class="site">Zero Cost AI Dating. Free, no sign-up, 18+</span></main>');
}

function all(people) {
  return page('all', '<h1>None of them are real. They\'ll still ask how your day went.</h1><span class="site">AI companions. Free to chat, no sign-up, 18+</span><div class="row">' +
    people.slice(0, 5).map(function (who) { return '<div class="of-' + who.uid + '"><img src="' + drawn(who.uid) + '"></div>'; }).join('') + '</div>');
}

async function main() {
  const playwright = require(process.env.E2E_PLAYWRIGHT || 'playwright');
  const people = JSON.parse(read('data/companions.json'));
  const asked = process.argv.slice(2);
  const jobs = people.map(function (who) { return [who.uid, one(who)]; }).concat([['companions', all(people)]])
    .filter(function (job) { return !asked.length || asked.includes(job[0]); });
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await playwright.chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    let bytes = 0;
    for (const [name, html] of jobs) {
      await tab.setContent(html, { waitUntil: 'load' });
      await tab.evaluate(function () { return document.fonts.ready; });
      const file = path.join(OUT, name + '.jpg');
      await tab.screenshot({ path: file, type: 'jpeg', quality: 80 });
      bytes += fs.statSync(file).size;
    }
    console.log(jobs.length + ' pictures, ' + Math.round(bytes / 1024) + ' KB.');
  } finally {
    await browser.close();
  }
}

main().catch(function (err) {
  console.error(err);
  process.exitCode = 1;
});
