#!/usr/bin/env node
/* ==========================================================================
   Zero Cost AI Dating — portrait builder
   Draws the illustrated portraits the demo profiles show, from the appearance
   table in seed/portraits.json, into public/img/people/:

     <uid>.svg        400x400, the face centred — round avatars and chat rows
     <uid>-card.svg   600x840, the face high in the frame — the swipe card,
                      whose lower two thirds sit under the card's text
     <uid>-cut.svg    480x560, the same person with nothing behind them, for the
                      companion pages, which put their own colour there

   Every person in the seed is fictional and every portrait is an illustration:
   the faces are DiceBear's "Lorelei" style by Lisa Wischofsky, released under
   CC0 1.0, so they cost nothing, need no attribution and cannot be mistaken
   for a photo of a real member. The backdrop and the shoulders are drawn here.

   DiceBear is dev-only and, like Playwright for the e2e suite, is NOT a
   dependency of this repo (`dependencies` and `devDependencies` stay empty).
   Install it somewhere else and point Node at it:

     npm install --prefix /tmp/dicebear @dicebear/core@9.4.3 @dicebear/collection@9.4.2
     NODE_PATH=/tmp/dicebear/node_modules node scripts/build-portraits.js

   The output is committed, so nothing here runs in production and the site
   never calls out to an avatar service. The rendering is deterministic: the
   same table in gives byte-identical files out.
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TABLE_PATH = path.join(ROOT, 'seed', 'portraits.json');
const OUT_DIR = path.join(ROOT, 'public', 'img', 'people');

/** DiceBear, from NODE_PATH or a path named in DICEBEAR_PATH, or a plain hint. */
function loadDiceBear() {
  const base = process.env.DICEBEAR_PATH ? path.resolve(process.env.DICEBEAR_PATH) + path.sep : '';
  try {
    return {
      core: require(base + '@dicebear/core'),
      collection: require(base + '@dicebear/collection')
    };
  } catch (err) {
    console.error('DiceBear is not installed. Install it outside the repo and point Node at it:\n' +
      '  npm install --prefix /tmp/dicebear @dicebear/core@9.4.3 @dicebear/collection@9.4.2\n' +
      '  NODE_PATH=/tmp/dicebear/node_modules node scripts/build-portraits.js');
    process.exit(3);
  }
}

const HEX = /^[0-9a-f]{6}$/;

/**
 * Check one row of the table, so a typo fails here and not as a blank face.
 * @param {string} uid the profile the row draws
 * @param {Object} row its appearance
 * @param {Object} schema Lorelei's option schema
 * @returns {void}
 */
function assertRow(uid, row, schema) {
  const props = schema.properties;
  const pick = function (key, option) {
    if (row[key] === undefined) return;
    const allowed = props[option].items.enum;
    if (allowed.indexOf(row[key]) === -1) {
      throw new Error(uid + ': "' + key + '" is ' + JSON.stringify(row[key]) + ', not one of ' + allowed.join(', '));
    }
  };
  ['hair', 'head', 'eyes', 'mouth', 'earrings', 'glasses', 'beard'].forEach(function (key) { pick(key, key); });
  ['skin', 'hairColor', 'top'].forEach(function (key) {
    if (!HEX.test(String(row[key]))) throw new Error(uid + ': "' + key + '" must be a 6-digit hex colour');
  });
  if (!Array.isArray(row.bg) || row.bg.length !== 2 || !row.bg.every(function (c) { return HEX.test(c); })) {
    throw new Error(uid + ': "bg" must be two 6-digit hex colours');
  }
}

/**
 * The face alone, as Lorelei draws it in its own 980x980 frame.
 * @param {Object} dice loaded DiceBear
 * @param {string} uid seeds whatever the row leaves to chance (nose, brows)
 * @param {Object} row appearance
 * @returns {string} an <svg> element
 */
function face(dice, uid, row) {
  const opts = {
    seed: uid,
    hair: [row.hair],
    hairColor: [row.hairColor],
    skinColor: [row.skin],
    head: [row.head],
    eyes: [row.eyes],
    mouth: [row.mouth],
    // Every brow in the set reads as calm except the two steepest.
    eyebrows: ['variant01', 'variant02', 'variant03', 'variant04', 'variant05', 'variant06', 'variant08', 'variant09', 'variant10'],
    beardProbability: row.beard ? 100 : 0,
    glassesProbability: row.glasses ? 100 : 0,
    earringsProbability: row.earrings ? 100 : 0,
    frecklesProbability: row.freckles ? 100 : 0,
    hairAccessoriesProbability: row.flowers ? 100 : 0
  };
  if (row.beard) opts.beard = [row.beard];
  if (row.glasses) opts.glasses = [row.glasses];
  if (row.earrings) { opts.earrings = [row.earrings]; opts.earringsColor = ['d4a52c']; }
  if (row.flowers) opts.hairAccessoriesColor = ['e86a8e'];
  return dice.core.createAvatar(dice.collection.lorelei, opts).toString();
}

/**
 * The same top for the large cut-out, whose neckline starts where the drawing's
 * neck ends and shows skin inside it. In the smaller two the neck stops short
 * of the collar, which only this size is big enough to show.
 */
function shouldersCut(color, skin) {
  const line = 'M266 858C322 985 405 1050 484 1056C566 1050 650 985 704 858';
  return '<path d="M20 2000L20 1190C20 1045 150 940 266 858L704 858C815 930 950 1045 950 1190L950 2000Z" fill="#' + color + '"/>' +
    '<path d="' + line + 'Z" fill="#' + skin + '"/>' +
    '<path d="' + line + '" stroke="#000000" stroke-opacity="0.16" stroke-width="12" fill="none"/>';
}

/** Shoulders and a plain top, in Lorelei's frame, drawn under the face so its neck sits in the neckline. */
function shoulders(color) {
  return '<path d="M20 2000L20 1190C20 1075 190 990 355 936L615 936C780 990 950 1075 950 1190L950 2000Z" fill="#' + color + '"/>' +
    '<path d="M355 936C385 1010 430 1050 485 1060C540 1050 585 1010 615 936" stroke="#000000" stroke-opacity="0.16" stroke-width="12" fill="none"/>';
}

/**
 * One finished portrait: backdrop, shoulders, then the face on top.
 * @param {string} uid profile id
 * @param {Object} row appearance
 * @param {string} faceSvg the Lorelei <svg>
 * @param {{w:number,h:number,size:number,cx:number,top:number,bare:boolean}} frame canvas, where the face's
 *   frame goes, and whether to leave the backdrop out
 * @returns {string} a standalone SVG document
 */
function compose(uid, row, faceSvg, frame) {
  const scale = frame.size / 980;
  // Lorelei's head turns slightly, so its centre line sits at 48% of the frame.
  const x = frame.cx - 0.48 * frame.size;
  const y = frame.top;
  const grad = 'bg-' + uid;
  const nested = faceSvg.replace(/^<svg /, '<svg x="' + fmt(x) + '" y="' + fmt(y) + '" width="' + fmt(frame.size) + '" height="' + fmt(frame.size) + '" ');
  const backdrop = frame.bare ? '' : '<defs><linearGradient id="' + grad + '" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#' + row.bg[0] + '"/><stop offset="1" stop-color="#' + row.bg[1] + '"/>' +
    '</linearGradient></defs>' +
    '<rect width="' + frame.w + '" height="' + frame.h + '" fill="url(#' + grad + ')"/>' +
    '<circle cx="' + fmt(frame.w * 0.82) + '" cy="' + fmt(frame.h * 0.14) + '" r="' + fmt(frame.w * 0.36) + '" fill="#ffffff" opacity="0.28"/>' +
    '<circle cx="' + fmt(frame.w * 0.12) + '" cy="' + fmt(frame.h * 0.62) + '" r="' + fmt(frame.w * 0.3) + '" fill="#ffffff" opacity="0.16"/>';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + frame.w + '" height="' + frame.h + '" viewBox="0 0 ' + frame.w + ' ' + frame.h + '">' + backdrop +
    '<g transform="translate(' + fmt(x) + ' ' + fmt(y) + ') scale(' + fmt(scale) + ')">' + (frame.bare ? shouldersCut(row.top, row.skin) : shoulders(row.top)) + '</g>' +
    nested +
    '</svg>\n';
}

function fmt(n) {
  return String(Math.round(n * 100) / 100);
}

// The square fills a round avatar with the face; the card keeps the face in
// the top band the card's text leaves clear, a little left of centre so the
// match ring in the top-right corner does not sit on it.
const SQUARE = { w: 400, h: 400, size: 380, cx: 200, top: 18 };
const CARD = { w: 600, h: 840, size: 380, cx: 270, top: -18 };
const CUT = { w: 480, h: 560, size: 470, cx: 240, top: 8, bare: true };

function main() {
  const dice = loadDiceBear();
  const table = JSON.parse(fs.readFileSync(TABLE_PATH, 'utf8'));
  const rows = table.portraits || {};
  const schema = dice.collection.lorelei.schema;
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const wanted = new Set();
  Object.keys(rows).sort().forEach(function (uid) {
    if (!/^[a-z0-9-]+$/.test(uid)) throw new Error('portrait key "' + uid + '" is not a plain uid');
    assertRow(uid, rows[uid], schema);
    const faceSvg = face(dice, uid, rows[uid]);
    fs.writeFileSync(path.join(OUT_DIR, uid + '.svg'), compose(uid, rows[uid], faceSvg, SQUARE));
    fs.writeFileSync(path.join(OUT_DIR, uid + '-card.svg'), compose(uid, rows[uid], faceSvg, CARD));
    fs.writeFileSync(path.join(OUT_DIR, uid + '-cut.svg'), compose(uid, rows[uid], faceSvg, CUT));
    wanted.add(uid + '.svg');
    wanted.add(uid + '-cut.svg');
    wanted.add(uid + '-card.svg');
  });

  // A portrait whose row was removed would otherwise ship forever.
  fs.readdirSync(OUT_DIR).forEach(function (name) {
    if (!wanted.has(name)) {
      fs.unlinkSync(path.join(OUT_DIR, name));
      console.log('removed stale ' + name);
    }
  });
  console.log('wrote ' + wanted.size + ' portraits to ' + path.relative(ROOT, OUT_DIR));
}

main();
