/* ==========================================================================
   Zero Cost AI Dating — the companions and what the pages say about them

   Each companion is written once, in public/data/voices/<uid>.json, and the
   pages are built from that. The numbers on the pages belong to the server.
   These hold the two ends together: a page that promises 30 messages where the
   server gives 25, or a companion whose own line its own filter would refuse,
   is found here and not by a visitor.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const read = function (file) { return fs.readFileSync(path.join(ROOT, file), 'utf8'); };
const COMPANIONS = JSON.parse(read('public/data/companions.json'));
const VOICES = COMPANIONS.map(function (one) { return JSON.parse(read('public/data/voices/' + one.uid + '.json')); });

/** Every string anywhere inside a value, with the way to it. */
function strings(value, at, out) {
  if (typeof value === 'string') out.push({ at: at, text: value });
  else if (value && typeof value === 'object') {
    Object.keys(value).forEach(function (key) { strings(value[key], at + '.' + key, out); });
  }
  return out;
}

test('every companion is written out in full, is an adult, and is on every list', async function () {
  const { COMPANIONS: described } = await import('../server/companions.mjs');
  const uids = COMPANIONS.map(function (one) { return one.uid; });
  assert.equal(uids.length, 31);
  assert.equal(new Set(uids).size, 31);
  assert.deepEqual(fs.readdirSync(path.join(PUBLIC, 'data', 'voices')).sort(), uids.map(function (u) { return u + '.json'; }).sort());
  assert.deepEqual(Object.keys(described).sort(), uids.slice().sort(), 'the photos describe the same 31');
  VOICES.forEach(function (voice, i) {
    const where = voice.uid;
    assert.equal(voice.uid, uids[i]);
    assert.ok(Number.isInteger(voice.age) && voice.age >= 21, where + ' is ' + voice.age);
    ['name', 'pronouns', 'city', 'job', 'tagline', 'hook'].forEach(function (key) {
      assert.ok(typeof voice[key] === 'string' && voice[key].trim(), where + ' has no ' + key);
    });
    ['about', 'vibe', 'starters', 'facts', 'likes', 'hello', 'again', 'topics', 'asks', 'bye', 'joke', 'unsure', 'recall', 'daily'].forEach(function (key) {
      assert.ok(Array.isArray(voice[key]) && voice[key].length, where + ' has no ' + key);
    });
  });
});

test('no companion says a line its own filter would refuse, or claims to be a person', async function () {
  const { fitToSay } = await import('../server/filter.mjs');
  const claims = /\b(?:i am|i'm) (?:a )?(?:real|human|not an ai|a person)\b/i;
  const wrong = [];
  let lines = 0;
  VOICES.forEach(function (voice) {
    ['hello', 'again', 'topics', 'moods', 'asks', 'thanks', 'bye', 'compliment', 'flirt', 'joke', 'unsure', 'recall', 'daily'].forEach(function (key) {
      strings(voice[key], voice.uid + '.' + key, []).forEach(function (one) {
        lines += 1;
        if (/\.(?:keys|re|match|when|on)\b/.test(one.at)) return;
        if (!fitToSay(one.text) || claims.test(one.text)) wrong.push(one.at + ': ' + one.text);
      });
    });
  });
  assert.ok(lines > 2000, 'looked at only ' + lines + ' lines');
  assert.deepEqual(wrong, []);
});

test('everything built from the companions is up to date', function () {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-companions.js'), '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr + '\nRun npm run build:companions');
});

test('each companion\'s page says it is an AI character and links to a chat with that one', function () {
  COMPANIONS.forEach(function (one) {
    const html = read('public/companions/' + one.uid + '.html');
    assert.match(html, /class="[^"]*\bai-label\b[^"]*">AI character</, one.uid + ' has no label');
    assert.ok(html.indexOf('chat.html?with=' + one.uid) !== -1, one.uid + ' has no way to a chat');
    assert.ok(fs.existsSync(path.join(PUBLIC, 'img', 'share', one.uid + '.jpg')), one.uid + ' has no picture to share');
  });
});

test('the companions\' pages describe themselves in no more than a search result shows', function () {
  // Past about 160 characters a search engine cuts a description off, with
  // whatever it ended on: for the companions' own pages that was "no sign-up."
  const pages = ['index.html', 'companions.html', '404.html', 'safety.html', 'terms.html', 'privacy.html', 'refunds.html']
    .concat(COMPANIONS.map(function (one) { return 'companions/' + one.uid + '.html'; }));
  const unescape = function (text) {
    return text.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  };
  const long = pages.map(function (page) {
    const found = /<meta name="description" content="([^"]*)"/.exec(read('public/' + page));
    return { page: page, length: found ? unescape(found[1]).length : 0 };
  }).filter(function (one) { return one.length === 0 || one.length > 160; });
  assert.deepEqual(long, [], 'descriptions missing or over 160 characters');
});

test('every number a page gives for a plan is the number the server keeps to', async function () {
  const { PLANS } = await import('../server/app.mjs');
  const { SCENES } = await import('../server/scenes.mjs');
  const ORDER = ['free', 'plus', 'action'];
  let found = 0;
  fs.readdirSync(PUBLIC).filter(function (name) { return name.endsWith('.html'); }).forEach(function (name) {
    const html = read('public/' + name);
    let m;
    const limit = /data-limit="([a-z]+)\.([a-z]+)">([^<]*)</g;
    while ((m = limit.exec(html)) !== null) {
      found += 1;
      assert.ok(PLANS[m[1]] && Object.hasOwn(PLANS[m[1]], m[2]), name + ' names ' + m[1] + '.' + m[2]);
      assert.equal(m[3], PLANS[m[1]][m[2]].toLocaleString('en-US'), name + ' ' + m[1] + '.' + m[2]);
    }
    const dates = /data-dates="([a-z]+)">([^<]*)</g;
    while ((m = dates.exec(html)) !== null) {
      const plan = m[1];
      found += 1;
      const open = SCENES.filter(function (s) { return ORDER.indexOf(s.plan) <= ORDER.indexOf(plan); }).length;
      assert.equal(Number(m[2]), open, name + ' dates on ' + plan);
    }
  });
  assert.ok(found >= 16, 'found only ' + found + ' numbers');
});

test('the form for making a companion offers what the server takes, and no more', async function () {
  const { VIBES, PRONOUNS, COLOURS } = await import('../server/made.mjs');
  const html = read('public/create.html');
  const css = read('public/css/people.css');
  const values = function (name) {
    return Array.from(html.matchAll(new RegExp('name="' + name + '" value="([^"]+)"', 'g')), function (m) { return m[1]; });
  };
  assert.deepEqual(values('vibe'), VIBES);
  assert.deepEqual(values('pronouns'), PRONOUNS);
  assert.deepEqual(values('colour'), COLOURS);
  COLOURS.forEach(function (colour) { assert.ok(css.indexOf('.of-' + colour) !== -1, 'people.css has no ' + colour); });
  assert.match(html, /id="make-age" type="number" min="21" max="80"/);
});

test('the site hands /api to the server, and the offline worker keeps none of it', function () {
  const vercel = JSON.parse(read('vercel.json'));
  const rule = vercel.rewrites.find(function (r) { return r.source === '/api/:path*'; });
  assert.match(rule.destination, /^https:\/\/[a-z]{20}\.supabase\.co\/functions\/v1\/api\/:path\*/);
  // Vercel does not pass its place headers on, so it writes the place into the
  // address (server/where.mjs). The first rule that fits is the one used.
  const asks = vercel.rewrites.filter(function (r) { return r.source === '/api/:path*'; });
  const goes = function (sent) {
    for (const r of asks) {
      let to = r.destination;
      const fits = (r.has || []).every(function (h) {
        const found = h.key in sent && new RegExp('^(?:' + h.value + ')$').exec(sent[h.key]);
        if (found) Object.entries(found.groups || {}).forEach(function (g) { to = to.replace(':' + g[0], g[1]); });
        return Boolean(found);
      });
      if (fits) { const q = new URL(to).searchParams; return [q.get('country'), q.get('region'), q.get('forceFunctionRegion')]; }
    }
  };
  assert.deepEqual(goes({ 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'NY' }), ['US', 'NY', 'us-east-1']);
  assert.deepEqual(goes({ 'x-vercel-ip-country': 'US' }), ['US', null, 'us-east-1']);
  assert.deepEqual(goes({ 'x-vercel-ip-country': 'IT', 'x-vercel-ip-country-region': 'CA' }), ['IT', null, 'us-east-1']);
  assert.deepEqual(goes({}), [null, null, 'us-east-1']);
  const daily = vercel.schedules.daily;
  assert.equal(daily.path, '/api/daily');
  assert.equal(daily.requestMethod, 'GET', 'schedules send POST unless told otherwise');
  assert.match(read('public/sw.js'), /url\.pathname\.indexOf\(BASE \+ 'api\/'\) === 0\) return;/);
});
