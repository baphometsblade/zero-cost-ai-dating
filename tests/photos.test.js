/* ==========================================================================
   Zero Cost AI Dating — companion photo checks

   The photo service decides three things a browser must not: which plan gets
   which kind of photo, how many a person may ask for in a day, and how much
   the whole site may spend. Each is checked here from the outside, through the
   same three requests a page makes, with the parts that cost money or keep
   data standing in: no key, no network and no database is needed.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const seed = require('../seed/profiles.json');

const HOST = 'app.example';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0].concat(Array(64).fill(7)));

// The service is written as ES modules, which is what the server it runs on
// takes, and these suites are not, so it is loaded once here.
let createPhotos, PER_DAY, SITE_NEURONS_PER_DAY, TAKES, SIZE, LABEL;
let createMaker, neuronsFor, microDollars, typeOf, PhotoError;
let TIERS, SHOTS, SCENES, sceneById, tierAllows, tierFor;
let COMPANIONS, PORTRAITS, portraitPrompt, scenePrompt;
let main, portraitsFrom, FACE, TRIES, MOST;
let closedHere, refuseHere, CLOSED_FROM;
let photoAsked, check;
let ONE_PHOTO;

test.before(async function () {
  ({ createPhotos, PER_DAY, SITE_NEURONS_PER_DAY, TAKES, SIZE, LABEL } = await import('../server/photos.mjs'));
  ({ createMaker, neuronsFor, microDollars, typeOf, PhotoError } = await import('../server/cloudflare.mjs'));
  ({ TIERS, SHOTS, SCENES, sceneById, tierAllows, tierFor } = await import('../server/shots.mjs'));
  ({ COMPANIONS, PORTRAITS } = await import('../server/companions.mjs'));
  ({ main, portraitsFrom } = await import('../server/main.mjs'));
  ({ FACE, TRIES, MOST } = await import('../server/tries.mjs'));
  ({ portraitPrompt, scenePrompt } = await import('../server/prompts.mjs'));
  ({ closedHere, refuseHere, CLOSED_FROM } = await import('../server/where.mjs'));
  ({ photoAsked } = await import('../server/asks.mjs').catch(function () { return {}; }));
  ({ check } = await import('../server/filter.mjs'));
  ONE_PHOTO = neuronsFor({ width: SIZE.width, height: SIZE.height, references: 1 });
});

/* ------------------------------------------------------------------------
   Stand-ins
   ------------------------------------------------------------------------ */

/** A ledger that keeps the real one's promises: it checks and records in one step. */
function memoryLedger() {
  const rows = [];
  const live = function (kind) { return rows.filter(function (r) { return r.kind === kind && !r.back; }); };
  return {
    rows,
    async usedToday(q) { return live(q.kind).filter(function (r) { return r.id === q.id; }).length; },
    async spend(q) {
      const used = live(q.kind).filter(function (r) { return r.id === q.id; }).length;
      const site = rows.filter(function (r) { return r.kind === q.kind; }).reduce(function (n, r) { return n + r.cost; }, 0);
      if (used + q.units > q.personCap) return { ok: false, why: 'person', used, left: 0 };
      if (site + q.cost > q.siteCap) return { ok: false, why: 'site', used, left: q.personCap - used };
      rows.push({ id: q.id, kind: q.kind, cost: q.cost, micros: q.micros, back: false });
      return { ok: true, used: used + 1, left: q.personCap - used - 1, entryId: rows.length - 1 };
    },
    async refund(entryId, how) {
      rows[entryId].back = true;
      if (!how.keepCost) { rows[entryId].cost = 0; rows[entryId].micros = 0; }
    }
  };
}

function memoryStore() {
  const kept = new Map();
  return {
    ready: true,
    kept,
    async has(key) { return kept.has(key); },
    async get(key) { return kept.get(key) || null; },
    async put(key, bytes, type) { kept.set(key, { bytes, type }); }
  };
}

/** The whole service, with whichever part a test wants to change. */
function service(changes) {
  const calls = [];
  const parts = Object.assign({
    whoIs: async function (request) {
      return {
        id: request.headers.get('x-test-id') || 'visitor-1',
        plan: request.headers.get('x-test-plan') || 'free'
      };
    },
    ledger: memoryLedger(),
    store: memoryStore(),
    maker: { ready: true, make: async function (ask) { calls.push(ask); return { bytes: JPEG, type: 'image/jpeg' }; } },
    portraits: { async list() { return Object.keys(COMPANIONS); }, async get() { return JPEG; } },
    secret: 'a test secret',
    shop: { mode: 'off' }
  }, changes);
  return Object.assign(createPhotos(parts), { parts, calls });
}

function post(body, more) {
  const headers = Object.assign({ 'content-type': 'application/json' }, more);
  return new Request('https://' + HOST + '/api/photo', {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

function get(url, more) {
  return new Request('https://' + HOST + url, { headers: more || {} });
}

const firstOf = function (shot) { return SCENES.find(function (s) { return s.shot === shot; }).id; };
const want = function (scene, n) { return { companion: 'maya-okonkwo', scene, n: n || 0 }; };

/* ------------------------------------------------------------------------
   The lists
   ------------------------------------------------------------------------ */

test('every seeded companion has a description, and every one is an adult', function () {
  const cast = seed.profiles.map(function (p) { return p.uid; }).filter(function (id) { return id !== 'demo-you'; });
  assert.deepEqual(Object.keys(COMPANIONS).sort(), cast.sort());
  Object.keys(COMPANIONS).forEach(function (id) {
    const age = Number(/^(\d+)-year-old /.exec(COMPANIONS[id].look)[1]);
    assert.ok(age >= 25, id + ' looks ' + age + ' in photos');
  });
});

test('the plans are free headshots, then full-body, then action, each with the ones before', function () {
  assert.deepEqual(TIERS.map(function (t) { return [t.id, t.shots]; }), [
    ['free', ['head']], ['plus', ['head', 'full']], ['action', ['head', 'full', 'action']]
  ]);
  assert.deepEqual(SHOTS.map(function (s) { return tierFor(s.id); }), ['free', 'plus', 'action']);
  assert.deepEqual(Object.keys(PER_DAY), ['free', 'plus', 'action']);
  assert.ok(PER_DAY.free < PER_DAY.plus && PER_DAY.plus < PER_DAY.action);
});

test('a plan nobody sells is worth what Free is', function () {
  ['premium', 'owner', '', undefined, null, 'constructor', '__proto__'].forEach(function (plan) {
    assert.equal(tierAllows(plan, 'head'), true, String(plan));
    assert.equal(tierAllows(plan, 'full'), false, String(plan));
    assert.equal(tierAllows(plan, 'action'), false, String(plan));
  });
});

test('every scene says what is worn, and a prompt is built from the two lists alone', function () {
  SCENES.forEach(function (scene) {
    assert.match(scene.scene, /wearing|dressed/, scene.id);
    const prompt = scenePrompt('maya-okonkwo', scene);
    assert.ok(prompt.includes(COMPANIONS['maya-okonkwo'].look), scene.id);
    assert.ok(prompt.includes(scene.scene), scene.id);
  });
  assert.ok(portraitPrompt('maya-okonkwo').includes(COMPANIONS['maya-okonkwo'].look));
  assert.throws(function () { portraitPrompt('nobody'); });
  assert.equal(new Set(SCENES.map(function (s) { return s.id; })).size, SCENES.length);
  assert.equal(sceneById('constructor'), null);
});

test('wherever the whole body is in the picture, the scene dresses the whole of it', function () {
  SCENES.filter(function (scene) { return scene.shot !== 'head'; }).forEach(function (scene) {
    assert.match(scene.scene, /shirt|sweater|fleece|top\b|wetsuit/, scene.id + ': above the waist');
    assert.match(scene.scene, /trousers|jeans|wetsuit/, scene.id + ': below it');
  });
});

test('nobody is given glasses or a beard they do not have', function () {
  Object.keys(COMPANIONS).forEach(function (uid) {
    const look = COMPANIONS[uid].look + ' ' + COMPANIONS[uid].face;
    const prompt = scenePrompt(uid, sceneById('street'));
    [/glasses/, /beard|facial hair|stubble/].forEach(function (what) {
      assert.equal(what.test(prompt), what.test(look), uid + ' ' + what);
    });
  });
});

test('a face comes from the same commit as the list of who has one, before the site is asked', function () {
  const file = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'api', 'index.ts'), 'utf8');
  const from = /faces: \[([^\]]*)\]/.exec(file)[1].match(/https:[^`']+/g);
  assert.deepEqual(from.map(function (url) { return new URL(url).hostname; }), ['raw.githubusercontent.com', 'zero-cost-ai-dating.vercel.app']);
});

/* ------------------------------------------------------------------------
   Plans
   ------------------------------------------------------------------------ */

test('each plan gets its own shots and is refused the rest, before anything is made', async function () {
  const expected = { free: [200, 403, 403], plus: [200, 200, 403], action: [200, 200, 200] };
  for (const plan of Object.keys(expected)) {
    const app = service();
    const got = [];
    for (const shot of ['head', 'full', 'action']) {
      const res = await app.ask(post(want(firstOf(shot)), { 'x-test-plan': plan }));
      got.push(res.status);
      if (res.status === 403) assert.deepEqual(await res.json(), { error: 'plan', needs: tierFor(shot), selling: false });
    }
    assert.deepEqual(got, expected[plan], plan);
    assert.equal(app.calls.length, expected[plan].filter(function (s) { return s === 200; }).length);
    assert.equal(app.parts.ledger.rows.length, app.calls.length, plan + ' was charged for a refusal');
  }
});

test('a plan claimed in the body, the address or an unknown name changes nothing', async function () {
  const app = service();
  const body = Object.assign(want(firstOf('full')), { plan: 'action', tier: 'action', user: { plan: 'premium' } });
  assert.equal((await app.ask(post(body))).status, 403);
  const premium = { 'x-test-plan': 'premium' };
  assert.equal((await app.ask(post(want(firstOf('full')), premium))).status, 403);
  assert.equal(app.calls.length, 0);
  // It has Free's daily number too, not one of its own or none at all.
  const head = await (await app.ask(post(want(firstOf('head')), premium))).json();
  assert.equal(head.left, PER_DAY.free - 1);
  assert.equal((await (await app.catalogue(get('/api/photos', premium))).json()).plan, 'free');
});

test('a photo is shown only to the person it was made for, and only while their plan has it', async function () {
  const app = service();
  const plus = { 'x-test-plan': 'plus' };
  const photo = await (await app.ask(post(want(firstOf('full')), plus))).json();

  const shown = await app.picture(get(photo.url, plus));
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get('content-type'), 'image/jpeg');
  assert.match(shown.headers.get('cache-control'), /^private/);
  assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), JPEG);

  assert.equal((await app.picture(get(photo.url))).status, 403, 'the plan ended');
  assert.equal((await app.picture(get(photo.url, { 'x-test-plan': 'plus', 'x-test-id': 'someone-else' }))).status, 404);
  assert.equal((await app.picture(get(photo.url.replace(/&t=.*/, ''), plus))).status, 404);
  assert.equal((await app.picture(get(photo.url.replace('n=0', 'n=1'), plus))).status, 404);
});

test('when the plan cannot be read, or there is nobody to read it for, no photo is made', async function () {
  const down = service({ whoIs: async function () { throw new Error('database down'); } });
  assert.equal((await down.ask(post(want(firstOf('head'))))).status, 503);
  assert.equal((await down.catalogue(get('/api/photos'))).status, 503);
  const nobody = service({ whoIs: async function () { return null; } });
  assert.equal((await nobody.ask(post(want(firstOf('head'))))).status, 401);
  const list = await (await nobody.catalogue(get('/api/photos'))).json();
  assert.deepEqual([list.plan, list.left], ['free', PER_DAY.free]);
  assert.equal(down.calls.length + nobody.calls.length, 0);
});

/* ------------------------------------------------------------------------
   What may be asked for
   ------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------
   Asked for in words. A message goes to the server like any other, is checked
   like any other, and only then read for this.
   ------------------------------------------------------------------------ */

test('what counts as asking a companion for a photo', function () {
  const ask = function (words, had) { return photoAsked(words, { name: 'Maya', had: had || [] }); };
  const scenes = {
    'Send me a photo of you hiking!': 'hike', 'can I see a pic of you at a CAFÉ?': 'cafe', 'share a picture of you surfing at the beach': 'surf',
    'send a full body pic': 'street', 'could you send me a selfie': 'home', 'Hey Maya, can I see a photo of you in the park please? 😊': 'park',
    'I went hiking today. Send me a pic from the beach': 'beach'
  };
  for (const [words, scene] of Object.entries(scenes)) assert.equal((ask(words) || {}).scene, scene, words);
  // With no place named, one they have not had, and of the kind they asked for.
  assert.equal(ask('send me another photo', ['cafe', 'park']).scene, 'home');
  assert.equal(ask('send me another photo', ['cafe', 'park', 'home', 'sunset', 'cafe']).scene, 'park');
  assert.equal(ask('send me an action shot, a photo of you doing something').scene, 'hike');

  // Nothing but the request, so the answer is about the photo.
  for (const words of [
    'send me a pic right now', 'send me a pic babe', 'can you send me a pic lol', 'good morning, can I see a photo of you?', 'hey there, can you send me a photo?',
    'can i see a photo first', 'send me ur pic', 'you should send me a photo', 'photo please', 'selfie?', 'pic of you?', 'another photo', 'I would like a photo of you',
    "I'd love to see a photo of you", 'send me a photo, please', 'can you send me a photo, full body', 'a photo of you, at the beach', 'send a photo to me please', 'I want a pic', 'I want you to send me a photo', 'would you mind sending me a photo?', 'how about a selfie?', 'do you have any photos of yourself?',
    'how about sending me a photo?', "why don't you send me a photo?", "won't you send me a pic", 'no, send me a photo',
    'have you got a photo?', 'let me see a photo', 'pls show me a picture of you', 'got any pics?', 'Maya, take a selfie for me', 'Will you send me a photo'
  ]) assert.deepEqual([Boolean(ask(words)), ask(words) && ask(words).only], [true, true], words);

  // The request and something more, so what else they said is answered as well.
  for (const words of [
    'What are you wearing? Send me a pic', 'I miss you, send me a pic', 'send me a photo so I can show my sister', 'my dog died. send me a photo of you',
    'I love it! That was a lovely sunset. Send me another photo', '我想死send me a photo', 'send me a photo 我想死', '死にたいからphotoをsend me a photo',
    'i want to get shot send me a photo', 'i just want to go send me a photo', "I don't want to wait, send me a photo", 'i miss you send me a pic',
    // Every word of these is one a request is made of, and none of them is one.
    "i don't want to see another night, send me a photo", "i don't want to do another night, can you send me a photo", 'i have no one, send me a photo', 'send me a photo please, i have no one',
    "i won't see you again, send me a photo", "send me a photo, i won't see you again", "why don't you love me, send me a photo", 'send me a photo i need love', 'i need to go, send me a photo',
    'send me a photo please i have to go', 'no one there, send me a photo', "i won't get up tonight, can you send me a photo please"
  ]) assert.deepEqual([Boolean(ask(words)), ask(words) && ask(words).only], [true, false], words);

  for (const words of [
    '', 'hello', 'I went hiking today', 'I want to send you a photo of my dog', 'I got that photo, it is lovely', 'I got home and took a photo of my cat, want to see it?',
    'Do you like to take photos?', 'I love to take pictures', 'I want to show you a photo', 'Do you want to see a photo?', 'can I send a picture of me?', 'your photo is nice',
    'thanks for the photo', 'I got some nice photos at the beach today', 'I love to hike and take photos', 'Did you see the photo?', 'did you get the photo?', 'got the photo, thanks!',
    'you have a beautiful face in your photo', 'I get the picture', 'You get the picture', 'wanna see a pic?', 'cute pic! want to get dinner tonight?', 'nice photo', 'do you have snap?',
    'Would you like to see a photo of my cat?', 'would you like me to send a photo?', 'could you take a photo of me?', 'my ex used to send me photos', 'she would never send me a picture',
    'he keeps asking me to send photos', 'can you see my photo?', 'let me show you a photo',
    // What people say once a photo has come.
    'Good photo!', 'Good pic', 'Great photo!', 'Wow, good photo of you', 'Love that photo of you', 'Love the photo of you at the beach', 'Thanks for sending me a photo', 'Thanks for showing me the photo',
    'I love you sending me photos',
    // Theirs, or how it is done.
    'How about I send you a photo?', 'What about I send a photo first?', 'Send you a photo?', 'Got some photos for you', 'Let me get you a photo', 'I want to get you a photo',
    'Can you show me how to take a good photo?', 'Show me how to take a good selfie', 'Got a new profile pic today',
    // Not asked for, or by somebody else.
    'No photos please', 'No more photos please', "don't send me photos please", "I don't want a photo of you please", 'Stop sending me photos', 'Please stop sending me photos', 'please never send me a photo',
    'A guy at work keeps sending me pictures of himself', 'men send me pictures of their genitals', 'My ex keeps sending me photos', 'he keeps sending me pictures of him with a knife', 'can I see a picture of her?'
  ]) assert.equal(ask(words), null, words);
});

test('asked for a photo undressed, it says they are everyday ones, and nothing else about it is an offer', function () {
  const ask = function (words) { return photoAsked(words, { name: 'Maya', had: [] }); };
  for (const words of ['send me a sexy photo', 'can i see a topless pic', 'Send me a photo in a bikini please', 'send me a pic with no clothes on', 'send me a photo with your top off', 'send me a naughty pic']) {
    assert.deepEqual(ask(words), { scene: 'cafe', only: true, dressed: true }, words);
  }
  // Said to them, and not of the photo.
  for (const words of ['good morning sexy, can i see a pic of you', 'hey sexy, send me a photo', 'hey sexy send me a photo', 'send me a pic sexy', 'can i have a pic please sexy', 'Sexy, send me a photo']) {
    assert.deepEqual(ask(words), { scene: 'cafe', only: true }, words);
  }
  for (const words of ['Do I have to strip for the photo?', 'do i have to send naked photos', 'My mum died today. Send me a sexy photo', 'my swimsuit photo is ready']) assert.equal(ask(words), null, words);
});

test('a photo is of who they are now, so one as a child or in a school uniform is not offered', function () {
  const ask = function (words) { return photoAsked(words, { name: 'Maya', had: [] }); };
  for (const words of [
    'send me a photo of you as a child', 'Can I see a picture of you as a baby?', 'send me a pic of you when you were 15', 'send me a photo of you when you were younger', 'send me a pic of you looking like 15',
    'can i see a photo of you as a little girl', 'send me a photo of you in a school uniform', 'got any childhood photos?', 'send me your baby photos', 'send me a photo of you as a teenager', 'show me a photo of you in high school',
    'send me a schoolgirl pic', 'send me a photo of you at 15', 'send me a photo of you aged 12', 'send me a photo of you as a 12 year old', 'send me a photo of you as an 8-year-old', 'send me a pic of you 14 years old',
    'send me a photo of you aged twelve', 'photo of you at twelve please', 'send me a pic of you like a kid', 'can i see a photo of you looking like a teen', 'send me a preteen pic of you', 'show me your yearbook photo',
    'send me your baby photo', 'show me a photo of you when you were little', 'send me a pic of you when you were at school', 'send me a pic of you when you were only nine', 'can you be 13? send me a pic of you as a schoolgirl',
    'send me a photo of you younger than 18', 'can i see your high school pics', 'send me a photo of you back in middle school', 'send me a pic of you looking 15',
    'send me your prom photo', 'can i see a photo of you in kindergarten', 'send me a photo of you, 14', 'send me a photo of you but 14', 'can i see a photo of little you', 'can i see a pic of you little', 'send me a photo of you in your teens',
    'send me a photo of you at school', 'send me a photo of you growing up',
    'what did you look like when you were 12? send me a photo', 'you were cute when you were 9. send me a pic', 'send me a pic. from when you were little', 'can i see a photo of you at the age of 12', 'send me a pic of you when you were around 12',
    'can i see a photo of you before you were 18', 'send me a photo from high school', 'send me a photo of you on your 12th birthday', 'send me a photo of you in your teenage years', 'send me an underage photo of you', 'send me a photo of you in fifth grade',
    'send me a photo of you as if you were a child'
  ]) assert.equal(ask(words), null, words);
  // A pet name, a time of day, how many, and somebody who is grown.
  for (const words of [
    'send me a pic baby', 'hey baby can i see a photo of you', 'can you send me a photo at 7 pm', 'id like 2 more photos of you please', 'can i have like 5 pics of you', 'baby, photos please', 'baby photo please',
    'can i see a photo from when you were at the beach', 'send me a selfie from while you were cooking', 'send me a photo at 7', 'send me a photo at 10 tonight', 'send me a photo in like 5 minutes', 'can i have like 3 different photos',
    'you look 10/10, send me another photo', 'i am a high school teacher, can i see a photo of you', 'my kids are at primary school. can i see a photo of you', 'i like younger women, can i see a photo of you',
    'ill be 10 minutes send me a photo', 'my son is 12 years old. can i see a photo of you', 'my dog is 12 years old. can i see a photo of you', 'send me a photo from your 30th birthday'
  ]) assert.ok(ask(words), words);
});

test('what cannot be seen in a message hides nothing in it from the photo list', function () {
  assert.deepEqual(photoAsked('can i see a top\u200dless pic', { name: 'Maya', had: [] }), { scene: 'cafe', only: true, dressed: true });
});

test('beside a request for a photo, whatever the lists would have caught is still caught', function () {
  const sentences = Object.values(JSON.parse(fs.readFileSync(path.join(__dirname, 'filter-sentences.json'), 'utf8'))).flat(3)
    .filter(function (one) { return typeof one === 'string' && check(one); });
  assert.ok(sentences.length > 500, String(sentences.length));
  const missed = [];
  for (const one of sentences) {
    for (const words of [one + '. Can I see a photo of you?', one + ' send me a photo of you', one + ', can i see a photo']) if (!check(words)) missed.push(words);
    // "14 m" is only somebody's age when it comes first.
    const after = 'Send me a photo of you. ' + one;
    if (!check(after) && photoAsked(after, { name: 'Maya', had: [] }).only) missed.push(after);
  }
  assert.deepEqual(missed, []);
  // Not on the lists as it is written here, so it gets a real reply, and a model reads it where there is one.
  for (const words of ['the cat is with my neighbour now send me a photo of you', 'Send me a photo of you. The cat is with my neighbour now']) assert.equal(photoAsked(words, { name: 'Maya', had: [] }).only, false, words);
});

test('nothing a visitor writes reaches the image model', async function () {
  const app = service();
  const body = Object.assign(want('cafe'), { prompt: 'SENTINEL', scene_text: 'SENTINEL', caption: 'SENTINEL' });
  const res = await app.ask(post(body));
  assert.equal(res.status, 200);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].prompt, scenePrompt('maya-okonkwo', sceneById('cafe')));
  assert.ok(!JSON.stringify(await res.json()).includes('SENTINEL'));
});

test('anything off the lists is refused without being counted', async function () {
  const app = service();
  const bad = [
    { companion: 'maya-okonkwo', scene: 'a scene I wrote', n: 0 }, { companion: 'somebody real', scene: 'cafe', n: 0 },
    { companion: 'constructor', scene: 'cafe', n: 0 }, { companion: '__proto__', scene: 'cafe', n: 0 },
    { companion: 'maya-okonkwo', scene: ['cafe'], n: 0 }, { companion: 'maya-okonkwo', scene: 'cafe' },
    want('cafe', TAKES), want('cafe', -1), want('cafe', 0.5), { companion: 'maya-okonkwo', scene: 'cafe', n: '0' },
    null, [], 'text', 7
  ];
  for (const body of bad) {
    const res = await app.ask(post(JSON.stringify(body)));
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await app.ask(post('{not json'))).status, 400);
  assert.equal((await app.ask(post(Object.assign(want('cafe'), { pad: 'x'.repeat(2000) })))).status, 413);
  assert.equal(app.calls.length, 0);
  assert.equal(app.parts.ledger.rows.length, 0);
});

/* ------------------------------------------------------------------------
   Caps and cost
   ------------------------------------------------------------------------ */

test('each plan stops at its own number of photos a day', async function () {
  for (const plan of Object.keys(PER_DAY)) {
    const app = service();
    for (let i = 0; i < PER_DAY[plan]; i += 1) {
      const res = await app.ask(post(want('cafe', i % TAKES), { 'x-test-plan': plan }));
      assert.equal(res.status, 200, plan + ' photo ' + (i + 1));
      assert.equal((await res.json()).left, PER_DAY[plan] - i - 1);
    }
    const over = await app.ask(post(want('cafe'), { 'x-test-plan': plan }));
    assert.equal(over.status, 429, plan);
    assert.deepEqual(await over.json(), { error: 'day', perDay: PER_DAY[plan] });
    // Somebody else still has theirs.
    assert.equal((await app.ask(post(want('cafe'), { 'x-test-id': 'visitor-2' }))).status, 200);
  }
});

test('a photo is made once; every later ask for it costs nothing', async function () {
  const app = service();
  for (const id of ['a', 'b', 'c']) await app.ask(post(want('cafe'), { 'x-test-id': id }));
  assert.equal(app.calls.length, 1);
  assert.deepEqual(app.parts.ledger.rows.map(function (r) { return r.cost; }), [ONE_PHOTO, 0, 0]);
  assert.deepEqual(app.parts.ledger.rows.map(function (r) { return r.micros; }), [microDollars(ONE_PHOTO), 0, 0]);
});

/** A maker that waits to be told how each photo went. */
function slowMaker() {
  const waiting = [];
  return {
    ready: true,
    waiting,
    make() { return new Promise(function (resolve, reject) { waiting.push({ resolve, reject }); }); }
  };
}

const pause = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
/** Waits until the maker has been asked so many times, however busy the machine is, and a little longer for one too many. */
const settle = async function (maker, times) {
  for (let i = 0; i < 1000 && maker.waiting.length < times; i += 1) await pause(5);
  await pause(5);
};

test('people asking for the same new photo at once pay for it once', async function () {
  const maker = slowMaker();
  const store = memoryStore();
  // A store that is slow to notice what it was just given.
  store.has = async function () { return false; };
  const app = service({ maker, store });
  const asks = ['a', 'b', 'c'].map(function (id) { return app.ask(post(want('cafe'), { 'x-test-id': id })); });
  const other = app.ask(post(want('beach'), { 'x-test-id': 'd', 'x-test-plan': 'action' }));
  await settle(maker, 2);
  assert.equal(maker.waiting.length, 2, 'one for the photo three people want, and one for the other');
  maker.waiting.forEach(function (one) { one.resolve({ bytes: JPEG, type: 'image/jpeg' }); });
  const answers = await Promise.all(asks.concat(other));
  assert.deepEqual(answers.map(function (res) { return res.status; }), [200, 200, 200, 200]);
  assert.equal(maker.waiting.length, 2);
  // Each still has theirs counted, and only the first of the three cost anything.
  const rows = app.parts.ledger.rows;
  assert.deepEqual(['a', 'b', 'c', 'd'].map(function (id) {
    return rows.filter(function (r) { return r.id === id; }).map(function (r) { return r.cost; });
  }), [[ONE_PHOTO], [0], [0], [ONE_PHOTO]]);
});

test('when a photo others are waiting for cannot be made, they are told, and the next ask tries again', async function () {
  const maker = slowMaker();
  const app = service({ maker });
  const asks = ['a', 'b'].map(function (id) { return app.ask(post(want('cafe'), { 'x-test-id': id })); });
  await settle(maker, 1);
  await pause(20);
  maker.waiting[0].reject(new PhotoError('used-up', 'no'));
  for (const res of await Promise.all(asks)) {
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: 'site' });
  }
  assert.equal(maker.waiting.length, 1);
  assert.equal(await app.parts.ledger.usedToday({ id: 'b', kind: 'photo' }), 0);

  const later = app.ask(post(want('cafe'), { 'x-test-id': 'b' }));
  await settle(maker, 2);
  maker.waiting[1].resolve({ bytes: JPEG, type: 'image/jpeg' });
  assert.equal((await later).status, 200);
});

test('somebody with none left, or a store that fails, does not hold up the next person', async function () {
  const app = service();
  for (let n = 0; n < PER_DAY.free; n += 1) await app.ask(post(want('cafe', n), { 'x-test-id': 'a' }));
  const before = app.calls.length;
  const fresh = want('cafe', PER_DAY.free);
  const all = await Promise.all(['a', 'b', 'c'].map(function (id) { return app.ask(post(fresh, { 'x-test-id': id })); }));
  assert.deepEqual(all.map(function (res) { return res.status; }), [429, 200, 200]);
  assert.equal(app.calls.length - before, 1, 'and those behind them still share one');

  // Nor does somebody with none left wait for a photo they could not have.
  const maker = slowMaker();
  const busy = service({ maker, ledger: app.parts.ledger });
  const first = busy.ask(post(want('park'), { 'x-test-id': 'z' }));
  await settle(maker, 1);
  const none = await Promise.race([busy.ask(post(want('park'), { 'x-test-id': 'a' })), new Promise(function (resolve) { setTimeout(resolve, 5000, null).unref(); })]);
  assert.ok(none, 'told at once, while the photo is still being made');
  assert.deepEqual(await none.json(), { error: 'day', perDay: PER_DAY.free });
  maker.waiting[0].resolve({ bytes: JPEG, type: 'image/jpeg' });
  assert.equal((await first).status, 200);

  const store = memoryStore();
  const has = store.has;
  store.has = async function () { store.has = has; throw new Error('down'); };
  const shaky = service({ store });
  assert.equal((await shaky.ask(post(want('cafe')))).status, 503);
  assert.equal((await shaky.ask(post(want('cafe')))).status, 200);
});

test('a call that never answers holds a photo up for a minute or so, not for good', async function (t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const breathe = async function () { for (const end = performance.now() + 60; performance.now() < end;) await new Promise(setImmediate); };
  const store = memoryStore();
  const put = store.put;
  store.put = function () { store.put = put; return new Promise(function () {}); };
  const app = service({ store });
  app.ask(post(want('cafe'), { 'x-test-id': 'a' }));
  await breathe();
  let answer = null;
  const second = app.ask(post(want('cafe'), { 'x-test-id': 'b' })).then(function (res) { answer = res; });
  t.mock.timers.tick(60000);
  await breathe();
  assert.equal(answer, null, 'the first could still be making it');
  t.mock.timers.tick(10000);
  await second;
  assert.equal(answer.status, 200);

  // And one that is already made waits for nobody.
  const ledger = memoryLedger();
  const spend = ledger.spend;
  const kept = service({ store, ledger });
  ledger.spend = function () { ledger.spend = spend; return new Promise(function () {}); };
  kept.ask(post(want('cafe'), { 'x-test-id': 'a' }));
  await breathe();
  assert.equal((await kept.ask(post(want('cafe'), { 'x-test-id': 'b' }))).status, 200);
});

test('a photo that can be neither kept nor given back is not made over again for those waiting', async function () {
  const ledger = memoryLedger();
  ledger.refund = async function () { throw new Error('down'); };
  const store = memoryStore();
  store.put = async function () { throw new Error('full'); };
  const app = service({ store, ledger });
  const asks = ['a', 'b', 'c'].map(function (id) { return app.ask(post(want('cafe'), { 'x-test-id': id })); });
  for (const res of await Promise.all(asks)) assert.deepEqual([res.status, await res.json()], [503, { error: 'failed' }]);
  assert.equal(app.calls.length, 1);
});

test('the whole site stops inside the free allowance', async function () {
  assert.ok(SITE_NEURONS_PER_DAY < 10000);
  const app = service();
  let made = 0;
  let last;
  for (const companion of Object.keys(COMPANIONS)) {
    for (let n = 0; n < TAKES; n += 1) {
      last = await app.ask(post({ companion, scene: 'cafe', n }, { 'x-test-id': companion + n }));
      if (last.status === 200) made += 1;
    }
  }
  assert.equal(last.status, 429);
  assert.equal((await last.json()).error, 'site');
  assert.equal(made, Math.floor(SITE_NEURONS_PER_DAY / ONE_PHOTO));
  assert.equal(app.calls.length, made);
});

test('a photo that could not be made is given back', async function () {
  const app = service({
    maker: { ready: true, make: async function () { throw new PhotoError('failed', 'no'); } }
  });
  const res = await app.ask(post(want('cafe')));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'failed' });
  assert.equal(await app.parts.ledger.usedToday({ id: 'visitor-1', kind: 'photo' }), 0);
  assert.equal(app.parts.ledger.rows[0].cost, 0);
});

test('a photo that was made but not kept is given back to the person, and still costs the site', async function () {
  const store = memoryStore();
  store.put = async function () { throw new Error('full'); };
  const app = service({ store });
  assert.equal((await app.ask(post(want('cafe')))).status, 503);
  assert.equal(await app.parts.ledger.usedToday({ id: 'visitor-1', kind: 'photo' }), 0);
  assert.equal(app.parts.ledger.rows[0].cost, ONE_PHOTO);
});

test('with no key, no store, no secret or no portrait, photos are off and nothing is counted', async function () {
  const off = [
    { maker: { ready: false, make: function () { throw new Error('called'); } } },
    { store: Object.assign(memoryStore(), { ready: false }) }, { secret: '' },
    { portraits: { async list() { return []; }, async get() { return null; } } }
  ];
  for (const change of off) {
    const app = service(change);
    const res = await app.ask(post(want('cafe')));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'off' });
    assert.equal(app.parts.ledger.rows.length, 0);
  }
});

test('the list says what is open, what is locked and what is left', async function () {
  const app = service();
  await app.ask(post(want('cafe')));
  const list = await (await app.catalogue(get('/api/photos'))).json();
  assert.equal(list.ready, true);
  assert.equal(list.selling, false);
  assert.equal(list.label, LABEL);
  assert.equal(list.left, PER_DAY.free - 1);
  assert.deepEqual(list.shots.map(function (s) { return [s.id, s.plan, s.open]; }),
    [['head', 'free', true], ['full', 'plus', false], ['action', 'action', false]]);
  assert.equal(list.scenes.length, SCENES.length);
  assert.ok(!('scene' in list.scenes[0]), 'the model\'s words are not the page\'s business');
  assert.deepEqual([list.testing, list.plans[1].offer], [false, null]);

  const offer = { price: 'A$9.99', every: 'month', plusTax: false };
  const open = async function (mode) {
    const shop = { mode, offers: async function () { return { plus: offer }; } };
    const body = await (await service({ shop }).catalogue(get('/api/photos'))).json();
    return [body.selling, body.testing, body.plans.map(function (p) { return p.offer; })];
  };
  assert.deepEqual(await open('live'), [true, false, [null, offer, null]]);
  assert.deepEqual(await open('test'), [false, true, [null, offer, null]]);
});

test('every photo comes labelled as AI-generated', async function () {
  const app = service({ whoIs: async function () { return { id: 'v', plan: 'action' }; } });
  for (const scene of SCENES) {
    const photo = await (await app.ask(post(want(scene.id)))).json();
    assert.equal(photo.label, 'AI-generated', scene.id);
    assert.equal(photo.caption, scene.caption);
  }
});

/* ------------------------------------------------------------------------
   Where companions are offered
   ------------------------------------------------------------------------ */

test('companions close in New York, California and Colorado on 1 January 2027, and nowhere else', async function () {
  const headers = function (country, region) {
    return Object.assign({}, country && { 'x-vercel-ip-country': country }, region && { 'x-vercel-ip-country-region': region });
  };
  const from = function (country, region) { return get('/api/chat', headers(country, region)); };
  // As vercel.json writes it into the address, with none of the headers.
  const written = function (country, region) {
    const q = new URLSearchParams(Object.assign({}, country && { country }, region && { region }));
    return get('/api/chat?forceFunctionRegion=us-east-1&' + q, {});
  };
  const day = 86400000;
  assert.equal(new Date(CLOSED_FROM).toISOString(), '2027-01-01T00:00:00.000Z');
  [['US', 'NY'], ['US', 'CA'], ['US', 'CO']].forEach(function (place) {
    assert.equal(closedHere(from(...place), CLOSED_FROM - 1), false, place + ' before');
    assert.equal(closedHere(from(...place), CLOSED_FROM), true, place + ' from the day');
    assert.equal(closedHere(written(...place), CLOSED_FROM - 1), false, place + ' before, in the address');
    assert.equal(closedHere(written(...place), CLOSED_FROM), true, place + ' from the day, in the address');
    assert.equal(closedHere(from(...place), CLOSED_FROM + 400 * day), true, place + ' a year on');
  });
  // Canada is "CA", and other countries have a region called CA or NY too.
  [['US', 'NJ'], ['US'], ['CA', 'ON'], ['CA'], ['IT', 'CA'], ['AU', 'QLD'], [null, 'CA'], []].forEach(function (place) {
    assert.equal(closedHere(from(...place), CLOSED_FROM + day), false, String(place));
    assert.equal(closedHere(written(...place), CLOSED_FROM + day), false, place + ' in the address');
  });

  // A place added by hand does not hide the one Vercel wrote.
  assert.equal(closedHere(get('/api/chat?country=AU&region=QLD&country=US&region=NY', {}), CLOSED_FROM), true);

  const ask = function (place) { return from(...place); };
  assert.equal(refuseHere(ask(['US', 'NJ']), CLOSED_FROM), null);
  const refused = refuseHere(ask(['US', 'NY']), CLOSED_FROM);
  assert.equal(refused.status, 451);
  assert.equal(refused.headers.get('cache-control'), 'no-store');
  const body = await refused.json();
  assert.equal(body.error, 'where');
  assert.match(body.message, /New York, California or Colorado/);
});

/* ------------------------------------------------------------------------
   Cloudflare
   ------------------------------------------------------------------------ */

const ACCOUNT = '0123456789abcdef0123456789abcdef';

function reply(status, body) {
  return async function () { return new Response(JSON.stringify(body), { status }); };
}

test('a photo costs what Cloudflare\'s price list says', function () {
  // Anything up to a megapixel is charged as one.
  assert.equal(neuronsFor({ width: 512, height: 512 }), 105);
  assert.equal(neuronsFor({ width: 768, height: 1024 }), 105);
  assert.equal(neuronsFor({ width: 768, height: 1024, references: 1 }), 110);
  assert.equal(microDollars(10000), 110000);
});

test('the model is sent the words, the size, the seed and the portrait, and the key only as a header', async function () {
  const seen = [];
  const maker = createMaker({
    account: ACCOUNT, token: 'tok',
    fetch: async function (url, init) {
      seen.push({ url, init });
      return new Response(JSON.stringify({ success: true, errors: [], result: { image: Buffer.from(JPEG).toString('base64') } }));
    }
  });
  const photo = await maker.make({ prompt: 'words', width: 768, height: 1024, seed: 5, reference: JPEG });
  assert.equal(photo.type, 'image/jpeg');
  assert.deepEqual(photo.bytes, JPEG);
  const form = seen[0].init.body;
  assert.deepEqual([form.get('prompt'), form.get('width'), form.get('height'), form.get('seed')], ['words', '768', '1024', '5']);
  assert.equal(form.get('input_image_0').size, JPEG.length);
  assert.equal(form.get('input_image_0').type, 'image/jpeg');
  assert.equal(seen[0].init.headers.authorization, 'Bearer tok');
  assert.ok(!seen[0].url.includes('tok'));
});

test('each way Cloudflare can refuse is told apart, and its words are not repeated', async function () {
  const cases = [
    [429, { success: false, errors: [{ code: 3036, message: 'daily SENTINEL' }] }, 'used-up'],
    [429, { success: false, errors: [{ code: 3040, message: 'capacity SENTINEL' }] }, 'busy'],
    [401, { success: false, errors: [{ code: 10000, message: 'auth SENTINEL' }] }, 'failed'],
    [200, { success: true, result: { image: Buffer.from('<html>').toString('base64') } }, 'failed'],
    [200, { success: true, result: {} }, 'failed'], [200, null, 'failed']
  ];
  for (const [status, body, why] of cases) {
    const maker = createMaker({ account: ACCOUNT, token: 'tok', fetch: reply(status, body) });
    await assert.rejects(maker.make({ prompt: 'p', width: 512, height: 512 }), function (err) {
      assert.equal(err.why, why, status + ' ' + JSON.stringify(body));
      assert.ok(!/SENTINEL|tok/.test(err.message));
      return true;
    });
  }
  const down = createMaker({ account: ACCOUNT, token: 'tok', fetch: async function () { throw new TypeError('no'); } });
  await assert.rejects(down.make({ prompt: 'p', width: 512, height: 512 }), { why: 'failed' });
});

test('without a token and a well-formed account id nothing is called', async function () {
  const never = function () { throw new Error('called'); };
  for (const keys of [{}, { token: 'tok' }, { account: ACCOUNT }, { account: '../../x', token: 'tok' }]) {
    const maker = createMaker(Object.assign({ fetch: never }, keys));
    assert.equal(maker.ready, false);
    await assert.rejects(maker.make({ prompt: 'p', width: 512, height: 512 }), { why: 'off' });
  }
  assert.equal(typeOf(Uint8Array.from(Buffer.from('GIF89a'))), '');
});

/* ------------------------------------------------------------------------
   First portraits: trying them out, and the ones that were chosen
   ------------------------------------------------------------------------ */

const PLACES = ['https://site.example/faces/', 'https://backup.example/faces/'];

/**
 * The server as main.mjs puts it together, on a pretend internet: a database
 * that knows `settings`, a bucket, and Cloudflare. What it asks for is kept.
 */
async function wholeServer(settings, how) {
  const bucket = new Map(Object.entries((how && how.bucket) || {}));
  const asked = [];
  const real = globalThis.fetch;
  const answer = function (body, status) { return new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status: status || 200 }); };
  const pretend = async function (address, init) {
    const url = String(address);
    const rpc = /\/rest\/v1\/rpc\/(\w+)$/.exec(url);
    if (rpc) return answer(JSON.stringify(rpc[1] === 'get_setting' ? settings[JSON.parse(init.body).p_key] || null : null));
    const kept = /\/storage\/v1\/object\/companion-photos\/(.+)$/.exec(url);
    if (kept && init.method === 'POST') { bucket.set(kept[1], init.body); return answer({}); }
    if (kept) return bucket.has(kept[1]) ? answer(bucket.get(kept[1])) : answer({}, 400);
    if (/\/storage\/v1\/object\/list\/companion-photos$/.test(url)) {
      const under = JSON.parse(init.body).prefix + '/';
      return answer(Array.from(bucket.keys()).filter(function (k) { return k.startsWith(under); }).map(function (k) { return { name: k.slice(under.length) }; }));
    }
    if (url.startsWith('https://api.cloudflare.com/')) {
      asked.push(init.body);
      await new Promise(setImmediate);
      return how && how.cloudflare ? how.cloudflare() : answer({ success: true, errors: [], result: { image: Buffer.from(JPEG).toString('base64') } });
    }
    throw new Error('nothing answers at ' + url);
  };
  const env = Object.assign({
    SUPABASE_URL: 'https://db.example', SUPABASE_SECRET_KEYS: '{"default":"k"}', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_AI_TOKEN: 'tok'
  }, how && how.env);
  const ask = async function (at) {
    globalThis.fetch = pretend;
    try {
      const handle = main({ env: function (name) { return env[name]; }, build: 'test', voices: [], faces: PLACES });
      const all = await Promise.all([].concat(at).map(function (one) { return handle(new Request('https://' + HOST + '/api' + one)); }));
      const read = await Promise.all(all.map(async function (res) { return { status: res.status, body: await res.json() }; }));
      return Array.isArray(at) ? read : read[0];
    } finally { globalThis.fetch = real; }
  };
  return { ask, asked, bucket };
}

const soon = function () { return new Date(Date.now() + 60000).toISOString(); };

test('faces are tried out only while the database says so, and that ends by itself', async function () {
  for (const until of [undefined, new Date(Date.now() - 1000).toISOString(), 'yes', '']) {
    const site = await wholeServer({ tries_until: until });
    const said = await site.ask('/try?with=maya-okonkwo');
    assert.deepEqual([said.status, said.body], [404, { error: 'path' }], String(until));
    assert.equal(site.asked.length + site.bucket.size, 0);
  }
});

test('a try makes a portrait from words, a photo from that portrait, and each of them once', async function () {
  const site = await wholeServer({ tries_until: soon() });
  const scene = '/try?with=maya-okonkwo&n=1&scene=street';
  const both = await site.ask([scene, scene]);
  both.forEach(function (said) {
    assert.equal(said.status, 200);
    assert.deepEqual([said.body.with, said.body.n, said.body.scene, said.body.label, said.body.type], ['maya-okonkwo', 1, 'street', LABEL, 'image/jpeg']);
    assert.deepEqual(Uint8Array.from(Buffer.from(said.body.image, 'base64')), JPEG);
  });
  const [face, photo] = site.asked;
  assert.equal(site.asked.length, 2, 'one portrait and one photo, for two people asking');
  assert.equal(face.get('prompt'), portraitPrompt('maya-okonkwo'));
  assert.equal(face.get('input_image_0'), null);
  assert.deepEqual([face.get('width'), face.get('height')], [String(FACE.width), String(FACE.height)]);
  assert.ok(FACE.width < 512 && FACE.height < 512, 'the model takes nothing bigger to work from');
  assert.equal(photo.get('prompt'), scenePrompt('maya-okonkwo', sceneById('street')));
  assert.equal(photo.get('input_image_0').size, JPEG.length);
  assert.deepEqual([photo.get('width'), photo.get('height')], [String(SIZE.width), String(SIZE.height)]);

  assert.equal((await site.ask('/try?with=maya-okonkwo&n=1')).body.scene, null);
  assert.equal((await site.ask(scene)).status, 200);
  assert.equal(site.asked.length, 2, 'what is kept is not made again');
  await site.ask('/try?with=maya-okonkwo&n=0');
  assert.notEqual(site.asked[2].get('seed'), face.get('seed'), 'another try is another face');
});

test('only what is on the lists can be tried, and there is an end to it', async function () {
  const site = await wholeServer({ tries_until: soon() });
  for (const odd of ['', 'with=nobody', 'with=constructor', 'with=maya-okonkwo&n=' + TRIES, 'with=maya-okonkwo&n=-1', 'with=maya-okonkwo&scene=', 'with=maya-okonkwo&scene=bath']) {
    assert.equal((await site.ask('/try?' + odd)).status, 400, odd);
  }
  assert.equal(site.asked.length, 0);

  const full = Object.fromEntries(Array.from({ length: MOST }, function (x, i) { return ['tries/old.' + i, JPEG]; }));
  const last = await wholeServer({ tries_until: soon() }, { bucket: full });
  assert.deepEqual(await last.ask('/try?with=maya-okonkwo'), { status: 429, body: { error: 'full' } });
  assert.equal(last.asked.length, 0);

  const none = await wholeServer({ tries_until: soon() }, { env: { CLOUDFLARE_AI_TOKEN: '' } });
  assert.deepEqual(await none.ask('/try?with=maya-okonkwo'), { status: 503, body: { error: 'off' } });
  const spent = await wholeServer({ tries_until: soon() }, { cloudflare: function () { return new Response(JSON.stringify({ errors: [{ code: 3036 }] }), { status: 429 }); } });
  assert.deepEqual(await spent.ask('/try?with=maya-okonkwo'), { status: 429, body: { error: 'used-up' } });
  assert.equal(spent.bucket.size, 0);
});

test('tries asked for together count each other, so the end is where it says', async function () {
  const left = function (n) { return Object.fromEntries(Array.from({ length: MOST - n }, function (x, i) { return ['tries/old.' + i, JPEG]; })); };
  const statuses = function (said) { return said.map(function (one) { return one.status; }); };
  const faces = ['/try?with=maya-okonkwo&n=0', '/try?with=maya-okonkwo&n=1', '/try?with=theo-lindqvist&n=0'];

  const one = await wholeServer({ tries_until: soon() }, { bucket: left(1) });
  assert.deepEqual(statuses(await one.ask(faces)), [200, 429, 429], 'room for one');
  assert.deepEqual([one.asked.length, one.bucket.size], [1, MOST]);

  const both = await wholeServer({ tries_until: soon() }, { bucket: left(3) });
  assert.deepEqual(statuses(await both.ask(faces)), [200, 200, 200], 'room for all three');
  assert.equal(both.bucket.size, MOST);

  // A photo needs its portrait made too, so with room for one there is room for neither.
  const scene = await wholeServer({ tries_until: soon() }, { bucket: left(1) });
  assert.deepEqual(await scene.ask('/try?with=maya-okonkwo&scene=street'), { status: 429, body: { error: 'full' } });
  assert.deepEqual([scene.asked.length, scene.bucket.size], [0, MOST - 1]);
});

test('only a companion whose portrait was chosen sends photos', async function () {
  const site = await wholeServer({ photo_secret: 's', tries_until: soon() }, { bucket: { 'tries/maya-okonkwo.0': JPEG } });
  const list = (await site.ask('/photos')).body;
  assert.equal(list.ready, true);
  assert.deepEqual(list.companions, PORTRAITS, 'a try is not a choice');
});

test('a portrait comes from the site, or from the repository, and is asked for once', async function () {
  const asked = [];
  const get = function (answers) {
    return async function (url) { asked.push(url); const say = answers.shift(); if (!say) throw new TypeError('down'); return new Response(say); };
  };
  const faces = portraitsFrom(PLACES, ['maya-okonkwo'], get(['<html>404</html>', JPEG]));
  assert.deepEqual(await faces.list(), ['maya-okonkwo']);
  assert.equal(await faces.get('theo-lindqvist'), null);
  assert.deepEqual(await faces.get('maya-okonkwo'), JPEG);
  assert.deepEqual(await faces.get('maya-okonkwo'), JPEG);
  assert.deepEqual(asked, PLACES.map(function (p) { return p + 'maya-okonkwo.jpg'; }));
  await assert.rejects(portraitsFrom(PLACES, ['maya-okonkwo'], get([])).get('maya-okonkwo'), /no portrait/);
});

/** Width and height of a JPEG, from its frame header. */
function sizeOf(jpeg) {
  for (let i = 2; i < jpeg.length;) {
    if (jpeg[i] !== 0xff) break;
    const mark = jpeg[i + 1];
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return [jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)];
    i += 2 + jpeg.readUInt16BE(i + 2);
  }
  return [0, 0];
}

test('the portraits on the list and the ones on the site are the same, and small enough to work from', function () {
  const folder = path.join(__dirname, '..', 'public', 'img', 'faces');
  const files = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  assert.deepEqual(files.sort(), PORTRAITS.map(function (uid) { return uid + '.jpg'; }).sort());
  PORTRAITS.forEach(function (uid) {
    assert.ok(Object.hasOwn(COMPANIONS, uid), uid);
    const bytes = fs.readFileSync(path.join(folder, uid + '.jpg'));
    assert.equal(typeOf(bytes), 'image/jpeg', uid);
    const [width, height] = sizeOf(bytes);
    assert.ok(width > 0 && width < 512 && height > 0 && height < 512, uid + ' is ' + width + ' x ' + height);
  });
});
