#!/usr/bin/env node
/* ==========================================================================
   Zero Cost AI Dating — the companions' own pages

   Every companion is written once, in public/data/voices/<uid>.json, and
   coloured once, in seed/portraits.json. Everything the site shows about them
   is made from those two here:

     public/data/companions.json    the short version every page loads
     public/css/people.css          each one's colours, as .of-<uid>
     public/companions/<uid>.html   a page each, whole without JavaScript
     public/companions.html         the list between its two markers
     public/index.html              the opening chat, the faces and three answers
     public/sitemap.xml             every page a search engine should know
     public/js/utils.js             each portrait's version, between two markers

   Every portrait is named with a version, `?v=` and a short hash of the
   file's bytes, wherever these pages name one. vercel.json lets the browser
   keep a picture whose address carries one for a year without asking again,
   which is only safe because a redrawn portrait gets a new address: the
   portraits were once redrawn under the same names, and a visitor who had seen
   them kept the old face for a year. A picture named without a version is
   asked about again on every load instead.

     node scripts/build-companions.js           write them
     node scripts/build-companions.js --check   fail if any is out of date

   No dependencies, and the same input always gives the same bytes. The
   pictures that links show when shared are drawn by build-share-images.js.
   ========================================================================== */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SITE = 'https://zero-cost-ai-dating.vercel.app/';

/** The order they are shown in: a mix of ages, jobs and moods near the top. */
const ORDER = [
  'maya-okonkwo', 'marcus-deleon', 'yuki-sorensen', 'bea-ferreira', 'jonah-kimball', 'fatima-bennani',
  'oliver-nakamura', 'camille-rousseau', 'kofi-mensah', 'wren-alsop', 'priya-raghunathan', 'theo-lindqvist',
  'lucia-moreno', 'rin-matsuda', 'diego-salcedo', 'nadia-haddad', 'isaiah-brooks', 'solveig-ramirez',
  'bram-de-vries', 'grace-tanaka-boyd', 'devin-alvarez', 'adaeze-nwosu', 'sam-whitfield', 'hana-bergstrom',
  'elliot-vance', 'simone-beaulieu', 'gil-abernathy', 'noor-rahimi', 'terrence-wu', 'amara-osei', 'tess-kowalczyk'
];

/** The six colours somebody making their own companion can pick from. */
const MADE = {
  coral: ['ffd9c7', 'f4a493'], violet: ['e9e3ff', 'c2b4f4'], teal: ['d8f3ee', '9ed8cb'],
  amber: ['fff1c9', 'f3cf73'], rose: ['fde2ef', 'f1aac8'], indigo: ['e0ecff', 'a6bff1']
};

/** Every page a search engine should know, beside the companions' own. */
const PAGES = ['', 'companions.html', 'create.html', 'plans.html', 'swipe.html', 'terms.html', 'privacy.html', 'refunds.html', 'safety.html'];

const read = function (file) { return fs.readFileSync(path.join(ROOT, file), 'utf8'); };
const esc = function (text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

/* --------------------------------------------------------------------------
   Colour
   -------------------------------------------------------------------------- */

function channels(hex) { return [0, 2, 4].map(function (i) { return parseInt(hex.slice(i, i + 2), 16) / 255; }); }

/** The same hue, dark enough to write on the pair with. */
function inkFor(hex) {
  const c = channels(hex);
  const max = Math.max.apply(null, c);
  const min = Math.min.apply(null, c);
  const d = max - min;
  let hue = 0;
  if (d) {
    if (max === c[0]) hue = ((c[1] - c[2]) / d + 6) % 6;
    else if (max === c[1]) hue = (c[2] - c[0]) / d + 2;
    else hue = (c[0] - c[1]) / d + 4;
  }
  const light = 0.15;
  const depth = 0.55 * light;
  return [0, 8, 4].map(function (n) {
    const k = (n + hue * 2) % 12;
    const value = light - depth * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  }).join('');
}

/* --------------------------------------------------------------------------
   Who they are
   -------------------------------------------------------------------------- */

function companions() {
  const portraits = JSON.parse(read('seed/portraits.json')).portraits;
  const files = fs.readdirSync(path.join(PUBLIC, 'data', 'voices')).map(function (f) { return f.replace(/\.json$/, ''); }).sort();
  if (files.join() !== ORDER.slice().sort().join()) throw new Error('ORDER in scripts/build-companions.js does not name the same companions as public/data/voices/');
  return ORDER.map(function (uid) {
    const voice = JSON.parse(read('public/data/voices/' + uid + '.json'));
    return { uid: uid, voice: voice, bg: portraits[uid].bg };
  });
}

/** The four most like this one, by the moods they share, then by turn in ORDER. */
function similar(one, all) {
  const at = all.indexOf(one);
  return all.filter(function (other) { return other !== one; }).map(function (other) {
    const shared = other.voice.vibe.filter(function (v) { return one.voice.vibe.indexOf(v) !== -1; }).length;
    return { other: other, shared: shared, far: (all.indexOf(other) - at + all.length) % all.length };
  }).sort(function (a, b) { return b.shared - a.shared || a.far - b.far; }).slice(0, 4).map(function (s) { return s.other; });
}

/* --------------------------------------------------------------------------
   The files
   -------------------------------------------------------------------------- */

function shortList(all) {
  const rows = all.map(function (one) {
    const v = one.voice;
    return JSON.stringify({
      uid: one.uid, name: v.name, age: v.age, pronouns: v.pronouns, city: v.city, job: v.job, tagline: v.tagline,
      hook: v.hook, vibe: v.vibe, starters: v.starters, hello: v.hello[0], speech: v.voice.speech
    });
  });
  return '[\n' + rows.join(',\n') + '\n]\n';
}

function colours(all) {
  const rule = function (name, bg) {
    return '.of-' + name + ' {\n  --of-a: #' + bg[0] + ';\n  --of-b: #' + bg[1] + ';\n  --of-ink: #' + inkFor(bg[1]) + ';\n}\n';
  };
  return '/* Written by scripts/build-companions.js from seed/portraits.json. Each\n   companion\'s two colours, and an ink of the same hue that reads on both. */\n\n' +
    all.map(function (one) { return rule(one.uid, one.bg); }).join('\n') +
    '\n/* The colours a made companion can have. */\n' +
    Object.keys(MADE).map(function (name) { return rule(name, MADE[name]); }).join('\n');
}

/**
 * A short hash of a file's bytes: what a picture's address carries as `?v=`,
 * so that new bytes are a new address. tests/static.test.js works it out the
 * same way and holds every address on these pages to it.
 * @param {string} rel a path under public/
 * @returns {string} eight hex digits
 */
function version(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC, rel))).digest('hex').slice(0, 8);
}

/** A path under public/ with its version. */
const versioned = function (rel) { return rel + '?v=' + version(rel); };

const portrait = function (uid, up) { return up + versioned('img/people/' + uid + '-cut.svg'); };

/** One card of the list. It is a link and nothing else, so the whole of it is one press. */
function card(one) {
  const v = one.voice;
  return '        <li data-vibe="' + v.vibe.join(' ') + '" data-they="' + esc(v.pronouns) + '">\n' +
    '          <a class="person of-' + one.uid + '" href="companions/' + one.uid + '.html">\n' +
    '            <img class="portrait" src="' + portrait(one.uid, '') + '" alt="" width="480" height="560" loading="lazy" decoding="async">\n' +
    '            <strong class="person-name">' + esc(v.name) + ', ' + v.age + '</strong>\n' +
    '            <span class="person-line">' + esc(v.tagline) + '</span>\n' +
    '          </a>\n' +
    '        </li>';
}

/** One face of the landing page's row. A link that works before any script has. */
function facePick(one, i) {
  return '          <li><a class="pick of-' + one.uid + '" href="companions/' + one.uid + '.html" data-pick="' + one.uid + '"' + (i ? '' : ' aria-current="true"') + '>' +
    '<img src="' + versioned('img/people/' + one.uid + '.svg') + '" alt="' + esc(one.voice.name) + '" width="96" height="96"' + (i < 12 ? '' : ' loading="lazy"') + ' decoding="async"></a></li>';
}

/** Whoever the landing page opens on: said hello already, with a box to answer in. */
function talkWindow(one) {
  const v = one.voice;
  return '        <div class="talk of-' + one.uid + '" id="talk" data-with="' + one.uid + '">\n' +
    '          <div class="talk-who">\n' +
    '            <p class="talk-name"><strong id="talk-name">' + esc(v.name) + '</strong> <span class="badge ai-label">AI character</span></p>\n' +
    '            <p class="talk-line" id="talk-line">' + esc(v.tagline) + '</p>\n' +
    '          </div>\n' +
    '          <img class="talk-face" id="talk-face" src="' + portrait(one.uid, '') + '" alt="" width="480" height="560" fetchpriority="high">\n' +
    '          <div class="talk-say">\n' +
    '            <p class="talk-hello" id="talk-hello" aria-live="polite">' + esc(v.hello[0]) + '</p>\n' +
    '            <form class="talk-form" id="talk-form">\n' +
    '              <label class="sr-only" id="talk-label" for="talk-text">Write back to ' + esc(v.name) + '</label>\n' +
    '              <input class="input" id="talk-text" type="text" maxlength="800" autocomplete="off" placeholder="Write back to ' + esc(v.name) + '">\n' +
    '              <button class="btn btn-of" type="submit">Send</button>\n' +
    '            </form>\n' +
    '          </div>\n        </div>';
}

/** The same thing said to three of them, answered out of their own files. */
const THREE = [['jonah-kimball', 2], ['camille-rousseau', 1], ['yuki-sorensen', 0]];
function badDay(all) {
  return '        <ul class="three">\n' + THREE.map(function (pick) {
    const one = all.find(function (c) { return c.uid === pick[0]; });
    return '          <li class="of-' + one.uid + '">\n' +
      '            <p class="three-said">' + esc(one.voice.moods.bad[pick[1]]) + '</p>\n' +
      '            <a class="three-who" href="companions/' + one.uid + '.html"><img class="avatar" src="' + versioned('img/people/' + one.uid + '.svg') + '" alt="" width="96" height="96" loading="lazy" decoding="async"><span><strong>' +
      esc(one.voice.name) + '</strong>, ' + esc(one.voice.job) + '</span></a>\n          </li>';
  }).join('\n') + '\n        </ul>';
}

function between(html, name, inside, file, js) {
  const from = js ? '// ' + name + ': written by scripts/build-companions.js' : '<!-- ' + name + ': written by scripts/build-companions.js -->';
  const to = js ? '// /' + name : '<!-- /' + name + ' -->';
  const a = html.indexOf(from);
  const b = html.indexOf(to);
  if (a === -1 || b < a) throw new Error(file + ' has lost its "' + name + '" markers');
  const indent = html.slice(html.lastIndexOf('\n', b) + 1, b);
  return html.slice(0, a + from.length) + '\n' + inside + '\n' + indent + html.slice(b);
}

/** "Portland" out of "Portland, OR". */
const town = function (city) { return city.split(',')[0]; };

function page(one, all, csp) {
  const v = one.voice;
  const name = esc(v.name);
  const title = 'Chat with ' + v.name + ', an AI companion · Zero Cost AI Dating';
  const about = v.name + ' is an AI character: ' + v.age + ', ' + v.job + ', ' + town(v.city) + '. ' + v.tagline + '. Free to chat, no sign-up.';
  const address = SITE + 'companions/' + one.uid + '.html';
  const picture = SITE + 'img/share/' + one.uid + '.jpg';
  const alt = v.name + ', drawn, beside the words: ' + v.tagline + '. AI companion.';
  const list = function (items, cls) {
    return '<ul class="' + cls + '">\n' + items.map(function (i) { return '            <li>' + esc(i.charAt(0).toUpperCase() + i.slice(1)) + '</li>'; }).join('\n') + '\n          </ul>';
  };
  const start = '../chat.html?with=' + one.uid;

  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
    '  <!-- Written by scripts/build-companions.js from public/data/voices/' + one.uid + '.json. Change that, not this. -->\n' +
    '  <meta charset="utf-8">\n' +
    '  <meta name="viewport" content="width=device-width, initial-scale=1">\n' + csp +
    '  <title>' + esc(title) + '</title>\n' +
    '  <meta name="description" content="' + esc(about) + '">\n' +
    '  <link rel="canonical" href="' + address + '">\n' +
    '  <meta property="og:type" content="profile">\n' +
    '  <meta property="og:site_name" content="Zero Cost AI Dating">\n' +
    '  <meta property="og:title" content="' + esc(title) + '">\n' +
    '  <meta property="og:description" content="' + esc(about) + '">\n' +
    '  <meta property="og:url" content="' + address + '">\n' +
    '  <meta property="og:image" content="' + picture + '">\n' +
    '  <meta property="og:image:type" content="image/jpeg">\n' +
    '  <meta property="og:image:width" content="1200">\n' +
    '  <meta property="og:image:height" content="630">\n' +
    '  <meta property="og:image:alt" content="' + esc(alt) + '">\n' +
    '  <meta name="twitter:card" content="summary_large_image">\n' +
    '  <meta name="twitter:title" content="' + esc(title) + '">\n' +
    '  <meta name="twitter:description" content="' + esc(about) + '">\n' +
    '  <meta name="twitter:image" content="' + picture + '">\n' +
    '  <meta name="twitter:image:alt" content="' + esc(alt) + '">\n' +
    '  <meta name="color-scheme" content="light dark">\n' +
    '  <link rel="icon" type="image/svg+xml" href="../favicon.svg">\n' +
    '  <link rel="apple-touch-icon" href="../img/icons/apple-touch-icon.png">\n' +
    '  <link rel="manifest" href="../manifest.webmanifest">\n' +
    '  <meta name="theme-color" content="#' + one.bg[1] + '">\n' +
    '  <script src="../js/theme-boot.js"></script>\n' +
    '  <link rel="stylesheet" href="../css/style.css">\n' +
    '  <link rel="stylesheet" href="../css/components.css">\n' +
    '  <link rel="stylesheet" href="../css/companions.css">\n' +
    '  <link rel="stylesheet" href="../css/people.css">\n' +
    '</head>\n<body class="app-shell co of-' + one.uid + '">\n' +
    '  <main id="main" data-companion="' + one.uid + '">\n\n' +

    '    <header class="meet">\n      <div class="meet-inner">\n' +
    '        <img class="meet-face" src="' + portrait(one.uid, '../') + '" alt="' + name + ', an illustration" width="480" height="560">\n' +
    '        <div class="meet-copy">\n' +
    '          <span class="badge ai-label">AI character</span>\n' +
    '          <h1>' + name + '</h1>\n' +
    '          <p class="meet-line">' + esc(v.tagline) + '</p>\n' +
    '          <p>' + v.age + ', ' + esc(v.pronouns) + ', ' + esc(v.job) + ' in ' + esc(v.city) + '</p>\n' +
    '          <blockquote class="meet-hello">' + esc(v.hello[0]) + '</blockquote>\n' +
    '          <a class="btn btn-of btn-lg" href="' + start + '">Write back to ' + name + '</a>\n' +
    '          <p class="meet-small">Free, no sign-up. ' + name + ' is made up, and no human writes the replies. 18 and over.</p>\n' +
    '        </div>\n      </div>\n    </header>\n\n' +

    '    <div class="container meet-body">\n' +
    '      <section>\n        <h2>Not sure what to say?</h2>\n        <p>' + esc(v.hook) + '</p>\n' +
    '        <ul class="say-list">\n' + v.starters.map(function (s, i) {
      return '          <li><a class="say" href="' + start + '&amp;say=' + (i + 1) + '">' + esc(s) + '</a></li>';
    }).join('\n') + '\n        </ul>\n      </section>\n\n' +

    '      <section class="meet-about">\n        <h2>About ' + name + '</h2>\n' +
    v.about.map(function (p) { return '        <p>' + esc(p) + '</p>'; }).join('\n') + '\n      </section>\n\n' +

    '      <section>\n        <h2>In ' + name + '\'s words</h2>\n        <ul class="fact-list">\n' +
    v.facts.map(function (f) { return '          <li>' + esc(f) + '</li>'; }).join('\n') + '\n        </ul>\n      </section>\n\n' +

    '      <section class="meet-three">\n' +
    '        <div>\n          <h2>Good for</h2>\n          ' + list(v.goodFor, 'plain-list') + '\n        </div>\n' +
    '        <div>\n          <h2>Likes</h2>\n          ' + list(v.likes, 'plain-list') + '\n        </div>\n' +
    '        <div>\n          <h2>Would rather not</h2>\n          ' + list(v.dislikes, 'plain-list') + '\n        </div>\n      </section>\n\n' +

    '      <section>\n        <h2>If you like ' + name + '</h2>\n        <ul class="people">\n' +
    similar(one, all).map(card).join('\n').replace(/href="companions\//g, 'href="').replace(/src="img\//g, 'src="../img/') + '\n        </ul>\n' +
    '        <p><a href="../companions.html">All 31 companions</a></p>\n      </section>\n    </div>\n  </main>\n\n' +
    '  <footer class="site-foot" data-foot></footer>\n\n' +
    '  <script src="../js/loader.js" data-scripts="js/utils.js js/api.js js/shell.js js/companion.js"></script>\n' +
    '</body>\n</html>\n';
}

/**
 * The version of every portrait in img/people/, for the addresses utils.js
 * makes while a page runs (ZC.util.portraitOf), keyed by the file's name
 * without `.svg`. Every shape is there, as the demo draws the others.
 */
function portraitVersions() {
  const names = fs.readdirSync(path.join(PUBLIC, 'img', 'people')).filter(function (f) { return /\.svg$/.test(f); }).sort();
  return '  const PORTRAIT_VERSIONS = Object.freeze({\n' + names.map(function (f) {
    return "    '" + f.replace(/\.svg$/, '') + "': '" + version('img/people/' + f) + "'";
  }).join(',\n') + '\n  });';
}

function sitemap(all) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PAGES.concat(all.map(function (one) { return 'companions/' + one.uid + '.html'; })).map(function (p) {
      return '  <url>\n    <loc>' + SITE + p + '</loc>\n  </url>\n';
    }).join('') + '</urlset>\n';
}

/** @returns {Object<string, string>} path under the repository -> what it should hold */
function build() {
  const all = companions();
  const gallery = read('public/companions.html');
  const csp = /  <!-- The firebase\.json CSP[\s\S]*?-->\n  <meta http-equiv="Content-Security-Policy"[^\n]*\n/.exec(gallery);
  if (!csp) throw new Error('public/companions.html has no CSP to copy');
  const out = {
    'public/data/companions.json': shortList(all),
    'public/css/people.css': colours(all),
    'public/companions.html': between(gallery, 'companions', all.map(card).join('\n'), 'public/companions.html'),
    'public/index.html': [['faces', all.map(facePick).join('\n')], ['window', talkWindow(all[0])], ['three', badDay(all)]].reduce(function (html, part) {
      return between(html, part[0], part[1], 'public/index.html');
    }, read('public/index.html')),
    'public/sitemap.xml': sitemap(all),
    'public/js/utils.js': between(read('public/js/utils.js'), 'portrait versions', portraitVersions(), 'public/js/utils.js', true)
  };
  all.forEach(function (one) { out['public/companions/' + one.uid + '.html'] = page(one, all, csp[0]); });
  return out;
}

module.exports = { ORDER: ORDER, MADE: MADE, build: build, companions: companions, inkFor: inkFor, version: version };

if (require.main === module) {
  const check = process.argv.indexOf('--check') !== -1;
  const files = build();
  const stale = Object.keys(files).filter(function (file) {
    const at = path.join(ROOT, file);
    return !fs.existsSync(at) || fs.readFileSync(at, 'utf8') !== files[file];
  });
  if (check) {
    if (stale.length) {
      console.error('Out of date: ' + stale.join(', ') + '\nRun: node scripts/build-companions.js');
      process.exit(1);
    }
    console.log(Object.keys(files).length + ' files are up to date.');
  } else {
    stale.forEach(function (file) {
      fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
      fs.writeFileSync(path.join(ROOT, file), files[file]);
    });
    console.log(stale.length ? 'Wrote ' + stale.length + ' of ' + Object.keys(files).length + ' files.' : 'Nothing had changed.');
  }
}
