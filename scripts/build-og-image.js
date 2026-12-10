#!/usr/bin/env node
/* ==========================================================================
   Zero Cost AI Dating — share image and app icon builder
   Renders the PNGs a link preview and a home-screen install need, which an
   SVG cannot stand in for:

     public/img/og-image.png                1200x630  the link-preview card
     public/img/icons/icon-192.png           192x192  the mark, for "any"
     public/img/icons/icon-512.png           512x512  the mark, for "any"
     public/img/icons/icon-maskable-512.png  512x512  full bleed, mark in the
                                                      central safe zone
     public/img/icons/apple-touch-icon.png   180x180  full bleed and opaque,
                                                      for iOS's home screen

   The icons are drawn from public/favicon.svg itself, so the mark has one
   source. The share image is an HTML template below, in the landing page's
   colours, type and radii, echoing its headline and its "Why you matched"
   card; the face on that card is Priya's illustrated portrait from
   public/img/people/, because the cast is fictional and a photo would read as
   a real member.

   Playwright renders both and, like DiceBear for the portraits and like the
   browser suite, is NOT a dependency of this repo. It is looked up the way
   e2e/harness.js looks it up: E2E_PLAYWRIGHT, then NODE_PATH.

     E2E_PLAYWRIGHT=/path/to/node_modules/playwright node scripts/build-og-image.js

   Chromium draws the text with the fonts installed on the machine: the brand
   stack ends in Inter, and the reasons' icons are emoji (Noto Color Emoji on
   Linux). The committed files were drawn with both, by Playwright 1.63.0's
   Chromium, and a rerun there reproduces them byte for byte; another machine
   may differ in the type. Each screenshot is re-encoded losslessly with plain
   zlib (the smallest of a few filter and deflate settings, and no alpha
   channel when every pixel is opaque): Chromium wrote the share image in
   229 KB, and it ships in 137 KB, which matters because sw.js precaches it.

   The PNGs are committed. Both hosts serve .png as `immutable` for a year, so
   a redraw that has to reach returning visitors needs a new file name (and
   the references to it: the manifest, the pages, the CORE list in sw.js).
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const FAVICON = path.join(PUBLIC_DIR, 'favicon.svg');
const PORTRAIT = path.join(PUBLIC_DIR, 'img', 'people', 'priya-raghunathan.svg');
const OG_OUT = path.join(PUBLIC_DIR, 'img', 'og-image.png');
const ICON_DIR = path.join(PUBLIC_DIR, 'img', 'icons');

/* --------------------------------------------------------------------------
   1. The icons, from favicon.svg
   -------------------------------------------------------------------------- */

/**
 * favicon.svg taken apart: its gradient, its rounded tile and its glyph. Read
 * by pattern rather than by a parser, so a change to the mark's shape flows
 * into every icon, and a change to the file's structure fails here loudly.
 * @returns {{defs:string, rect:string, glyph:string}} the three pieces
 */
function readMark() {
  const svg = fs.readFileSync(FAVICON, 'utf8');
  const defs = /<defs>[\s\S]*?<\/defs>/.exec(svg);
  const rect = /<rect\b[^>]*\/>/.exec(svg);
  const glyph = /<path\b[^>]*\/>/.exec(svg);
  if (!defs || !rect || !glyph || !/viewBox="0 0 64 64"/.test(svg)) {
    throw new Error('public/favicon.svg is no longer a 64x64 <defs>, <rect>, <path>; update readMark()');
  }
  return { defs: defs[0], rect: rect[0], glyph: glyph[0] };
}

/**
 * The mark as an SVG document.
 * @param {Object} mark from readMark()
 * @param {{bleed:boolean, scale:number}} opts bleed: square corners, so the
 *   tile fills the canvas; scale: the glyph's size, about the tile's centre
 * @returns {string} SVG markup, 64x64 user units
 */
function markSvg(mark, opts) {
  const rect = opts.bleed ? mark.rect.replace(/\srx="[^"]*"/, '') : mark.rect;
  const s = opts.scale;
  const glyph = s === 1 ? mark.glyph
    : '<g transform="translate(' + (32 - 32 * s) + ' ' + (32 - 32 * s) + ') scale(' + s + ')">' + mark.glyph + '</g>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' + mark.defs + rect + glyph + '</svg>';
}

// What each icon is. The two full-bleed ones lose the tile's rounded corners,
// because whoever shows them cuts their own shape: iOS a rounded square, an
// Android launcher anything that keeps the central circle of 80% diameter.
// The heart keeps its favicon proportions in both: its farthest pixel is 75%
// of the way to that circle's edge (tests/pwa.test.js holds it inside), so a
// larger `scale` here would still fit up to about 1.3.
const ICONS = [
  { file: 'icon-192.png', size: 192, bleed: false, scale: 1 },
  { file: 'icon-512.png', size: 512, bleed: false, scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, bleed: true, scale: 1 },
  { file: 'apple-touch-icon.png', size: 180, bleed: true, scale: 1 }
];

/* --------------------------------------------------------------------------
   2. The share image
   -------------------------------------------------------------------------- */

/**
 * The share image as one self-contained HTML document: the favicon and the
 * portrait are inlined, so nothing is fetched and nothing can be missing.
 * @param {Object} mark from readMark()
 * @returns {string} HTML for a 1200x630 viewport
 */
function ogHtml(mark) {
  const dataUri = function (svg) { return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'); };
  const logo = dataUri(markSvg(mark, { bleed: false, scale: 1 }));
  const face = dataUri(fs.readFileSync(PORTRAIT, 'utf8'));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  :root {
    --brand-400: #ff6b8a; --brand-500: #e8446a; --brand-600: #c2244b;
    --accent-400: #8b7bf0; --brand-soft: #ffe6ec; --accent-soft: #ece9fd;
    --bg: #fbf7f6; --bg-sunken: #f1eae8; --surface: #ffffff; --border: #e9dfdd;
    --text: #1f1a1b; --text-muted: #6d6164; --on-brand: #ffffff;
    --radius: 14px; --radius-lg: 22px; --radius-full: 999px;
    --font-sans: ui-sans-serif, -apple-system, 'Segoe UI', Roboto, Inter, sans-serif;
  }
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 512px;
    gap: 44px;
    align-items: center;
    padding: 0 64px 0 72px;
    font-family: var(--font-sans);
    color: var(--text);
    background-color: var(--bg);
    background-image: radial-gradient(560px 440px at 90% 4%, rgba(232, 68, 106, 0.20), transparent 64%);
    -webkit-font-smoothing: antialiased;
  }
  .copy { display: flex; flex-direction: column; gap: 30px; }
  .brand { display: flex; align-items: center; gap: 16px; font-size: 30px; font-weight: 800; letter-spacing: -0.02em; }
  .brand img { width: 58px; height: 58px; filter: drop-shadow(0 6px 14px rgba(232, 68, 106, 0.32)); }
  h1 {
    font-size: 80px; font-weight: 800; line-height: 1.02; letter-spacing: -0.04em;
    background: linear-gradient(120deg, var(--text) 34%, var(--brand-600));
    -webkit-background-clip: text; background-clip: text; color: transparent;
    padding-bottom: 6px;
  }
  .sub { font-size: 27px; line-height: 1.35; color: var(--text-muted); font-weight: 500; max-width: 560px; }
  .pills { display: flex; flex-wrap: wrap; gap: 10px; }
  .pill {
    padding: 8px 16px; border-radius: var(--radius-full); background: var(--surface);
    border: 1px solid var(--border); color: var(--text-muted); font-size: 19px; font-weight: 600;
  }
  .art {
    padding: 22px; border-radius: 30px;
    background: #fbe9ef;
    border: 1px solid var(--border);
    box-shadow: 0 4px 10px rgba(31, 22, 26, 0.07), 0 18px 40px rgba(31, 22, 26, 0.10);
  }
  .card {
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
    box-shadow: 0 1px 2px rgba(31, 22, 26, 0.06), 0 2px 6px rgba(31, 22, 26, 0.05);
  }
  .card-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 18px 22px; border-bottom: 1px solid var(--border); font-size: 22px; font-weight: 700;
  }
  .badge {
    padding: 5px 12px; border-radius: var(--radius-full); background: var(--brand-600); color: var(--on-brand);
    font-size: 14px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
  }
  .card-body { display: flex; flex-direction: column; gap: 16px; padding: 20px; }
  .who { display: flex; align-items: center; gap: 12px; white-space: nowrap; }
  .who img { width: 58px; height: 58px; border-radius: 50%; border: 2px solid var(--surface); box-shadow: 0 0 0 1px var(--border); }
  .who .name { font-size: 23px; font-weight: 700; }
  .who .meta { font-size: 16px; color: var(--text-muted); }
  .score {
    margin-left: auto; display: inline-flex; align-items: center; gap: 8px; padding: 5px 13px 5px 5px;
    border-radius: var(--radius-full); background: var(--bg-sunken); border: 1px solid var(--border);
    font-size: 16px; font-weight: 700;
  }
  .ring {
    position: relative; width: 50px; height: 50px; border-radius: 50%;
    background: conic-gradient(from -90deg, var(--brand-400) 0%, var(--brand-500) 47%, var(--accent-400) 94%, rgba(31, 22, 26, 0.10) 94%);
  }
  .ring::after { content: ''; position: absolute; inset: 5px; border-radius: 50%; background: rgba(16, 10, 13, 0.88); }
  .ring span { position: absolute; inset: 0; z-index: 1; display: grid; place-items: center; color: #fff; font-size: 17px; font-weight: 800; }
  .reasons { display: flex; flex-direction: column; gap: 8px; }
  .reason {
    display: flex; gap: 10px; align-items: flex-start; padding: 9px 14px; border-radius: var(--radius);
    background: var(--bg-sunken); border: 1px solid var(--border); font-size: 16px; font-weight: 600; line-height: 1.4;
  }
  .reason i { font-style: normal; font-size: 18px; line-height: 1.3; }
</style>
</head>
<body>
  <div class="copy">
    <div class="brand"><img src="${logo}" alt="">Zero Cost Dating</div>
    <h1>Dating that actually explains itself</h1>
    <p class="sub">Every match arrives with the reasons behind it, scored on your device.</p>
    <div class="pills"><span class="pill">No AI API calls</span><span class="pill">$0 a month to run</span></div>
  </div>
  <div class="art">
    <div class="card">
      <div class="card-head"><span>Why you matched</span><span class="badge">Great fit</span></div>
      <div class="card-body">
        <div class="who">
          <img src="${face}" alt="">
          <div><p class="name">Priya, 29</p><p class="meta">4 km away · active today</p></div>
          <span class="score"><span class="ring"><span>94</span></span>match</span>
        </div>
        <div class="reasons">
          <p class="reason"><i>✨</i>You both love hiking, live music and cooking</p>
          <p class="reason"><i>🧭</i>Very similar outlook — you match closely on openness and warmth</p>
          <p class="reason"><i>💬</i>Your bios both mention climbing and vinyl</p>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/* --------------------------------------------------------------------------
   3. PNG, re-encoded with plain zlib
   -------------------------------------------------------------------------- */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (function () {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/** CRC-32 as PNG chunks carry it. */
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** Paeth predictor, from the PNG specification. */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode an 8-bit RGB or RGBA, non-interlaced PNG — what Chromium writes —
 * into RGBA pixels.
 * @param {Buffer} png the file
 * @returns {{width:number, height:number, rgba:Buffer}} the pixels
 */
function decodePng(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') header = data;
    if (type === 'IDAT') idat.push(data);
    offset += 12 + length;
  }
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const depth = header[8];
  const colorType = header[9];
  if (depth !== 8 || (colorType !== 2 && colorType !== 6) || header[12] !== 0) {
    throw new Error('unsupported PNG: depth ' + depth + ', colour type ' + colorType + ', interlace ' + header[12]);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= bpp ? up[x - bpp] : 0;
      const value = filter === 0 ? src[x]
        : filter === 1 ? src[x] + a
          : filter === 2 ? src[x] + b
            : filter === 3 ? src[x] + ((a + b) >> 1)
              : src[x] + paeth(a, b, c);
      row[x] = value & 0xff;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < rows.length; i += bpp, j += 4) {
    rgba[j] = rows[i];
    rgba[j + 1] = rows[i + 1];
    rgba[j + 2] = rows[i + 2];
    rgba[j + 3] = bpp === 4 ? rows[i + 3] : 255;
  }
  return { width: width, height: height, rgba: rgba };
}

/**
 * The filtered scanlines PNG compresses: each row prefixed with its filter
 * type. With `only` set every row uses that filter; without it each row gets
 * the one that leaves it smallest by the usual sum-of-magnitudes guess.
 * @param {Buffer} rows unfiltered pixel rows, `stride` bytes each
 * @param {number} stride bytes per row
 * @param {number} height rows
 * @param {number} bpp bytes per pixel
 * @param {number|null} only a filter type 0-4, or null for adaptive
 * @returns {Buffer} the filtered data
 */
function filterRows(rows, stride, height, bpp, only) {
  const out = Buffer.alloc((stride + 1) * height);
  const trial = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : null;
    let bestCost = Infinity;
    for (let filter = 0; filter < 5; filter += 1) {
      if (only !== null && filter !== only) continue;
      let cost = 0;
      for (let x = 0; x < stride; x += 1) {
        const a = x >= bpp ? row[x - bpp] : 0;
        const b = up ? up[x] : 0;
        const c = up && x >= bpp ? up[x - bpp] : 0;
        const predicted = filter === 0 ? 0
          : filter === 1 ? a
            : filter === 2 ? b
              : filter === 3 ? (a + b) >> 1
                : paeth(a, b, c);
        const value = (row[x] - predicted) & 0xff;
        trial[x] = value;
        cost += value < 128 ? value : 256 - value;
      }
      if (cost < bestCost) {
        bestCost = cost;
        out[y * (stride + 1)] = filter;
        trial.copy(out, y * (stride + 1) + 1);
      }
    }
  }
  return out;
}

/**
 * Encode RGBA pixels as a PNG: RGB when every pixel is opaque, filtered and
 * deflated whichever of a few standard ways comes out smallest. No ancillary
 * chunks, so the bytes depend on nothing but the pixels.
 * @param {{width:number, height:number, rgba:Buffer}} image the pixels
 * @returns {Buffer} the file
 */
function encodePng(image) {
  const { width, height, rgba } = image;
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const bpp = opaque ? 3 : 4;
  const stride = width * bpp;
  const rows = Buffer.alloc(stride * height);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += bpp) {
    rows[j] = rgba[i];
    rows[j + 1] = rgba[i + 1];
    rows[j + 2] = rgba[i + 2];
    if (bpp === 4) rows[j + 3] = rgba[i + 3];
  }
  let idat = null;
  [null, 0, 1, 2, 4].forEach(function (only) {
    const filtered = filterRows(rows, stride, height, bpp, only);
    [zlib.constants.Z_DEFAULT_STRATEGY, zlib.constants.Z_FILTERED].forEach(function (strategy) {
      const packed = zlib.deflateSync(filtered, { level: 9, memLevel: 9, strategy: strategy });
      if (!idat || packed.length < idat.length) idat = packed;
    });
  });
  const chunk = function (type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* --------------------------------------------------------------------------
   4. Render
   -------------------------------------------------------------------------- */

/**
 * Screenshot one HTML document at an exact size and write it re-encoded.
 * @param {Object} browser a Playwright browser
 * @param {string} html the document
 * @param {number} width viewport width, CSS px = image px
 * @param {number} height viewport height
 * @param {boolean} transparent keep the canvas transparent where nothing is drawn
 * @param {string} file where to write the PNG
 * @returns {Promise<void>}
 */
async function render(browser, html, width, height, transparent, file) {
  const page = await browser.newPage({ viewport: { width: width, height: height }, deviceScaleFactor: 1 });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(function () { return document.fonts.ready.then(function () { return true; }); });
    const shot = await page.screenshot({ type: 'png', omitBackground: transparent });
    const png = encodePng(decodePng(shot));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, png);
    console.log('wrote ' + path.relative(ROOT, file) + '  ' + width + 'x' + height + '  ' +
      (png.length / 1024).toFixed(1) + ' KB');
  } finally {
    await page.close();
  }
}

async function main() {
  const playwright = require(path.join(ROOT, 'e2e', 'harness.js')).loadPlaywright();
  if (!playwright) {
    console.error('Playwright not found. Install it outside the repo and point this script at it:\n' +
      '  npm install --prefix /tmp/playwright playwright@1.63.0\n' +
      '  npx --yes playwright@1.63.0 install chromium\n' +
      '  E2E_PLAYWRIGHT=/tmp/playwright/node_modules/playwright node scripts/build-og-image.js');
    process.exit(3);
  }
  const mark = readMark();
  const browser = await playwright.chromium.launch();
  try {
    for (const icon of ICONS) {
      const svg = markSvg(mark, icon);
      const html = '<!DOCTYPE html><html><head><style>html,body{margin:0;width:100%;height:100%;background:transparent}' +
        'svg{display:block;width:100%;height:100%}</style></head><body>' + svg + '</body></html>';
      await render(browser, html, icon.size, icon.size, !icon.bleed, path.join(ICON_DIR, icon.file));
    }
    await render(browser, ogHtml(mark), 1200, 630, false, OG_OUT);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  main().catch(function (err) {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { readMark: readMark, markSvg: markSvg, ogHtml: ogHtml, decodePng: decodePng, encodePng: encodePng, ICONS: ICONS };
