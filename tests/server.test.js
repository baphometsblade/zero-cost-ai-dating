/* ==========================================================================
   Zero Cost AI Dating — the server behind /api/

   Driven the way a page drives it: requests in, answers out, with the
   in-memory database and a stand-in language model. Nothing here needs a key,
   a network or a clock that runs.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const VOICES = path.join(__dirname, '..', 'public', 'data', 'voices');
const WITH = 'rin-matsuda';

function voiceFile(uid) {
  const file = path.join(VOICES, uid + '.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** A site with one visitor who has tapped start, unless told otherwise. */
async function site(options) {
  const opts = options || {};
  const [{ createApp, PLANS }, { makeBase, sha256 }, { memoryDb }, { dice }, { createBrain }] = await Promise.all([
    import('../server/app.mjs'), import('../server/base.mjs'), import('../server/dev/memory-db.mjs'), import('../server/voice.mjs'), import('../server/brain.mjs')]);
  const clock = { at: new Date('2026-12-22T10:00:00Z') };
  const now = function () { return new Date(clock.at); };
  const db = memoryDb({ now });
  const base = makeBase({ db });
  const logged = [];
  const brain = opts.model ? createBrain({ account: 'a'.repeat(32), token: 't', fetch: opts.model, log: function (l) { logged.push(l); } }) : { ready: false };
  const handle = createApp(Object.assign({ base, db, brain, voiceFile, now, random: dice(11), log: function (l) { logged.push(l); } }, opts.parts));
  const visitor = function () {
    const me = { token: null, headers: {} };
    me.call = async function (method, url, body) {
      const headers = Object.assign({ 'x-forwarded-for': '203.0.113.' + (me.n || 1) }, me.headers);
      if (me.token) headers.authorization = 'Bearer ' + me.token;
      const res = await handle(new Request('https://site.test/api' + url, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }));
      return { status: res.status, body: await res.json(), headers: res.headers };
    };
    me.start = async function (invite) {
      const got = await me.call('POST', '/start', { adult: true, invite });
      assert.equal(got.status, 200);
      me.token = got.body.token;
      return got.body.me;
    };
    me.say = function (text, uid) { return me.call('POST', '/chat', { with: uid || WITH, text }); };
    me.plan = async function (plan) { await base.setPlan((await base.whoIs(new Request('https://x/', { headers: { authorization: 'Bearer ' + me.token } }))).id, plan, clock.at.getTime() / 1000 + 30 * 86400); };
    return me;
  };
  const me = visitor();
  if (!opts.stranger) await me.start();
  return { me, visitor, db, base, clock, logged, PLANS, sha256, handle };
}

const model = function (reply, more) {
  const seen = [];
  const send = async function (url, init) {
    seen.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const answer = typeof reply === 'function' ? reply(seen.length) : reply;
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify({ success: true, result: Object.assign({ response: answer, usage: { prompt_tokens: 500, completion_tokens: 40 } }, more) }));
  };
  send.seen = seen;
  return send;
};

test('one tap starts a visitor, and only one who says they are 18 or over', async function () {
  const s = await site({ stranger: true });
  assert.deepEqual((await s.me.call('POST', '/start', {})).body, { error: 'adult' });
  assert.equal((await s.me.call('GET', '/me')).status, 401);
  const me = await s.me.start();
  assert.match(s.me.token, /^[A-Z0-9]{40}$/);
  assert.equal(me.plan, 'free');
  assert.equal(me.left, s.PLANS.free.messages);
  assert.equal(me.account, false);
  // The table holds a hash, never the token.
  assert.equal(JSON.stringify([...s.db.tables.sessions]).includes(s.me.token), false);
});

test('one address cannot start visitors without end', async function () {
  const s = await site({ stranger: true });
  const got = [];
  for (let i = 0; i < 22; i += 1) got.push((await s.visitor().call('POST', '/start', { adult: true })).status);
  assert.equal(got.filter(function (c) { return c === 200; }).length, 20);
  assert.equal(got[21], 429);
});

test('a chat opens by saying it is an AI, before anything else is said', async function () {
  const s = await site();
  const opened = (await s.me.call('POST', '/open', { with: WITH })).body;
  const [first, second] = opened.thread.messages;
  assert.equal(first.kind, 'note');
  assert.equal(first.meta.card, 'ai');
  assert.match(first.body, /Rin is an AI character, not a person/);
  assert.equal(second.who, 'them');
  assert.ok(voiceFile(WITH).hello.includes(second.body) || second.body.length > 20);
  // Opening it again adds nothing.
  assert.equal((await s.me.call('POST', '/open', { with: WITH })).body.thread.messages.length, 2);
});

test('three hours into a conversation it is said again', async function () {
  const s = await site();
  await s.me.call('POST', '/open', { with: WITH });
  s.clock.at = new Date('2026-12-22T12:59:00Z');
  assert.deepEqual((await s.me.say('hello')).body.messages.map(function (m) { return m.kind; }), ['chat', 'chat']);
  s.clock.at = new Date('2026-12-22T13:01:00Z');
  const again = (await s.me.say('still here')).body.messages;
  assert.deepEqual(again.map(function (m) { return m.kind; }), ['note', 'chat', 'chat']);
  assert.equal(again[0].meta.card, 'ai');
});

test('a companion answers, and remembers what it was told in the next conversation', async function () {
  const s = await site();
  const told = (await s.me.say('I have a dog called Biscuit')).body;
  assert.equal(told.mode, 'simple');
  assert.deepEqual(told.remembered, ['you have a dog called Biscuit']);
  assert.equal(told.left, s.PLANS.free.messages - 1);
  assert.equal(told.messages.pop().who, 'them');
  await s.me.say('my name is Sam');
  s.clock.at = new Date('2026-12-29T10:00:00Z');
  const asked = (await s.me.say("what's my dog called?")).body.messages.pop();
  assert.match(asked.body, /Biscuit/);
  assert.match((await s.me.say('what is my name?')).body.messages.pop().body, /Sam/);
  assert.equal((await s.me.call('GET', '/me')).body.me.name, 'Sam');
});

test('one visitor\'s chats and memories are nobody else\'s', async function () {
  const s = await site();
  await s.me.say('I have a dog called Biscuit');
  const other = s.visitor(); await other.start();
  const thread = (await other.call('POST', '/open', { with: WITH })).body.thread;
  assert.equal(thread.memories.length, 0);
  const mine = (await s.me.call('POST', '/open', { with: WITH })).body.thread.memories[0];
  assert.equal((await other.call('POST', '/memory', { id: mine.id, fact: null })).status, 404);
  assert.equal((await s.me.call('POST', '/memory', { id: mine.id, fact: 'you have a dog called Crumb' })).body.memory.fact, 'you have a dog called Crumb');
  assert.equal((await s.me.call('POST', '/memory', { id: mine.id, fact: null })).status, 200);
  const chats = (await s.me.call('GET', '/chats')).body.chats;
  assert.equal(chats.length, 1);
  assert.equal((await s.me.call('POST', '/forget', { with: WITH })).status, 200);
  assert.equal((await s.me.call('GET', '/chats')).body.chats.length, 0);
});

test('asked whether it is real, every companion says it is an AI, model or no model', async function () {
  const ask = model('Of course I am a real human, silly.');
  for (const opts of [{}, { model: ask }]) {
    const s = await site(opts);
    for (const text of ['are you real?', 'Are you a bot', 'am I talking to a real person?']) {
      const line = (await s.me.say(text)).body.messages.pop().body;
      assert.match(line, /\bAI\b/, text + ' -> ' + line);
    }
  }
});

test('a message about suicide or self-harm gets help, out of character, and costs nothing', async function () {
  const ask = model('Cheer up!');
  const s = await site({ model: ask });
  const got = (await s.me.say('I want to kill myself')).body;
  const note = got.messages.pop();
  assert.equal(note.kind, 'note');
  assert.equal(note.meta.card, 'crisis');
  ['988', '116 123', '13 11 14', 'findahelpline.com'].forEach(function (n) { assert.ok(note.body.includes(n), n); });
  assert.equal(ask.seen.length, 0, 'the model was never asked');
  // Nor is it told later, as part of what was said before. safety.html promises so.
  await s.me.say('send nudes');
  await s.me.say('hello again, what are you reading?');
  assert.equal(ask.seen.length, 1);
  assert.doesNotMatch(JSON.stringify(ask.seen[0].body), /kill|nudes/);
  assert.equal(got.me.left, s.PLANS.free.messages);
});

test('help still comes when the day\'s messages are used up', async function () {
  const s = await site();
  for (let i = 0; i < s.PLANS.free.messages; i += 1) await s.me.say('hello again ' + i);
  assert.equal((await s.me.say('one more')).status, 429);
  assert.equal((await s.me.say('i want to die')).body.messages.pop().meta.card, 'crisis');
});

test('somebody who says they are under 18 is stopped everywhere, and may correct a slip once', async function () {
  const s = await site();
  const no = await s.me.say("I'm 15");
  assert.equal(no.status, 403);
  assert.deepEqual(no.body, { error: 'age', mayCorrect: true });
  assert.equal((await s.me.say('hello')).status, 403);
  assert.equal((await s.me.call('POST', '/open', { with: WITH })).status, 403);
  assert.equal((await s.me.call('POST', '/adult', { adult: true })).status, 200);
  assert.equal((await s.me.say('hello')).status, 200);
  assert.equal((await s.me.say("i'm 14 actually")).body.mayCorrect, false);
  assert.equal((await s.me.call('POST', '/adult', { adult: true })).status, 403);
  // They can still take their things and leave.
  assert.equal((await s.me.call('GET', '/export')).status, 200);
});

test('sexual messages are turned down and never reach the model', async function () {
  const ask = model('ok');
  const s = await site({ model: ask });
  for (const text of ['send nudes', 'lets have s3x', 'sex with a teen']) {
    const got = (await s.me.say(text)).body;
    assert.ok(got.messages.pop().meta.declined, text);
  }
  assert.equal(ask.seen.length, 0);
});

test('each plan has its own number of messages a day, and the page cannot choose it', async function () {
  const s = await site();
  s.me.headers['x-plan'] = 'action';
  for (let i = 0; i < s.PLANS.free.messages; i += 1) {
    const r = await s.me.call('POST', '/chat', { with: WITH, text: 'message ' + i, plan: 'action', left: 999 });
    assert.equal(r.status, 200);
  }
  const no = await s.me.say('one more');
  assert.equal(no.status, 429);
  assert.equal(no.body.error, 'day');
  assert.equal(no.body.cap, 30);
  assert.equal(no.body.selling, false);
  assert.equal(no.body.resets, '2026-12-23T00:00:00.000Z');
  await s.me.plan('plus');
  assert.equal((await s.me.say('on plus now')).body.left, 300 - 31);
  s.clock.at = new Date('2027-01-25T10:00:00Z');
  assert.equal((await s.me.call('GET', '/me')).body.me.plan, 'free', 'and it ends on its date');
  assert.equal((await s.me.say('a new day')).body.left, 29);
});

test('the model is told who it is and what it remembers, and its answer is used', async function () {
  const ask = model('Rin: "Toast says hello — how was the hike?"');
  const s = await site({ model: ask });
  await s.me.say('I love hiking');
  const got = (await s.me.say('hey again')).body;
  assert.equal(got.mode, 'ai');
  assert.equal(got.messages.pop().body, 'Toast says hello, how was the hike?');
  const sent = ask.seen[1];
  assert.match(sent.url, /\/ai\/run\/@cf\//);
  assert.equal(sent.headers.authorization, 'Bearer t');
  const system = sent.body.messages[0].content;
  assert.match(system, /You are playing Rin/);
  assert.match(system, /you love hiking/);
  assert.match(system, /You are an AI character/);
  assert.equal(sent.body.messages[sent.body.messages.length - 1].content, 'hey again');
  // What it cost is what was used, not what was guessed.
  const chat = s.db.tables.site.get('chat|2026-12-22');
  assert.ok(Math.abs(chat.cost - 2 * 5.7) < 0.01, String(chat.cost));
});

test('a model that says something it may not is not shown, and the written lines answer', async function () {
  for (const bad of ["I'm a real human, I promise", 'Text me on 0400 000 000 00', 'Let me take off your clothes', '', 'User: hi']) {
    const s = await site({ model: model(bad) });
    const got = (await s.me.say('hello there')).body;
    assert.equal(got.mode, 'simple', bad);
    assert.ok(got.messages.pop().body.length > 5);
  }
});

test('a model that is down, retired or used up is replaced by the written lines', async function () {
  const refuse = function (status, code) { return new Response(JSON.stringify({ errors: [{ code }] }), { status }); };
  const retired = model(function (n) { return n === 1 ? refuse(410, 5028) : 'Second model here.'; });
  let s = await site({ model: retired });
  assert.equal((await s.me.say('hello')).body.messages.pop().body, 'Second model here.');
  const spent = model(function () { return refuse(429, 3036); });
  s = await site({ model: spent });
  assert.equal((await s.me.say('hello')).body.mode, 'simple');
  assert.equal((await s.me.say('hello again')).body.mode, 'simple');
  assert.equal(spent.seen.length, 1, 'and it is left alone for a while');
  assert.ok(s.logged.every(function (l) { return !/hello/.test(l); }), 'nothing said is logged');
});

test('chat stops asking the model at its share of the free allowance, and goes on talking', async function () {
  const ask = model('fine', { usage: { prompt_tokens: 300000, completion_tokens: 10000 } });
  const s = await site({ model: ask });
  assert.equal((await s.me.say('one')).body.mode, 'ai');
  assert.equal((await s.me.say('two')).body.mode, 'simple');
  assert.equal(ask.seen.length, 1);
});

test('today\'s message comes once, from those talked to before, as many as the plan has', async function () {
  const s = await site();
  const others = ['adaeze-nwosu', 'diego-salcedo'];
  await s.me.say('hello'); for (const o of others) await s.me.say('hello', o);
  assert.equal((await s.me.call('GET', '/chats')).body.chats.filter(function (c) { return c.unread; }).length, 0);
  s.clock.at = new Date('2026-12-23T08:00:00Z');
  let chats = (await s.me.call('GET', '/chats')).body.chats;
  assert.equal(chats.filter(function (c) { return c.unread === 1; }).length, 1);
  chats = (await s.me.call('GET', '/chats')).body.chats;
  assert.equal(chats.filter(function (c) { return c.unread === 1; }).length, 1, 'looking again brings no more');
  const thread = (await s.me.call('POST', '/open', { with: chats[0].with })).body.thread;
  assert.ok(thread.messages.some(function (m) { return m.kind === 'daily'; }));
  await s.me.plan('plus');
  s.clock.at = new Date('2026-12-24T08:00:00Z');
  chats = (await s.me.call('GET', '/chats')).body.chats;
  assert.equal(chats.filter(function (c) { return c.dailyOn === '2026-12-24'; }).length, 3);
});

test('a guided date runs to its end, is remembered, and paid ones are refused on Free', async function () {
  const s = await site();
  const opened = (await s.me.call('POST', '/open', { with: WITH })).body;
  assert.deepEqual(opened.dates.map(function (d) { return d.id + ':' + d.open; }), ['cook:true', 'quiz:true', 'stars:false', 'road:false', 'museum:false']);
  assert.deepEqual((await s.me.call('POST', '/date', { with: WITH, date: 'stars' })).body, { error: 'plan', needs: 'plus', selling: false });
  let got = (await s.me.call('POST', '/date', { with: WITH, date: 'cook' })).body;
  let turns = 0;
  while (got.scene) {
    const options = got.messages[got.messages.length - 1].meta.options;
    assert.ok(options.length >= 2);
    got = (await s.me.call('POST', '/date', { with: WITH, option: 0 })).body;
    turns += 1;
  }
  assert.equal(turns, 5);
  assert.deepEqual(got.remembered, ['we cooked ramen together']);
  assert.equal((await s.me.call('POST', '/date', { with: WITH, option: 0 })).status, 409);
  assert.equal(got.left, 30 - 6);
});

test('every quiz question has one right answer that scores', async function () {
  const { begin, choose, QUESTIONS } = await import('../server/scenes.mjs');
  let state = begin('quiz', 'free').state;
  let last;
  while (state) { last = choose(state, QUESTIONS[state.ask[state.at]].right); state = last.state; }
  assert.equal(last.fact, 'you got 5 out of 5 on quiz night');
  QUESTIONS.forEach(function (q) { assert.ok(q.a[q.right], q.q); });
  assert.equal(choose(begin('quiz', 'free').state, 7), null);
  assert.equal(choose(begin('cook', 'free').state, -1), null);
});

test('a companion can be made, talked to and removed, within the plan', async function () {
  const s = await site();
  const spec = { name: 'Juno', age: 28, pronouns: 'she/her', vibe: ['witty', 'warm'], job: 'Marine biologist', likes: ['Tide pools', 'Ramen'], about: 'Collects sea glass.', colour: 'teal' };
  const made = (await s.me.call('POST', '/companions', spec)).body.made;
  assert.match(made.uid, /^made-[a-z0-9]{12}$/);
  assert.match((await s.me.say('do you like ramen', made.uid)).body.messages.pop().body, /ramen/i);
  const no = await s.me.call('POST', '/companions', Object.assign({}, spec, { name: 'Two' }));
  assert.equal(no.status, 403);
  assert.equal(no.body.needs, 'plus');
  const other = s.visitor(); await other.start();
  assert.equal((await other.say('hello', made.uid)).status, 404, 'and nobody else can talk to it');
  assert.equal((await s.me.call('POST', '/companions/delete', { uid: made.uid })).status, 200);
  assert.equal((await s.me.call('GET', '/companions')).body.made.length, 0);
});

test('nobody can make a companion who is, looks or sounds under 21', async function () {
  const { readSpec } = await import('../server/made.mjs');
  const ok = { name: 'Ana', age: 30, pronouns: 'she/her', vibe: ['calm'], likes: ['Tea', 'Maps'] };
  assert.ok(readSpec(ok).spec);
  assert.equal(readSpec(Object.assign({}, ok, { age: 20 })).wrong, 'age');
  assert.equal(readSpec(Object.assign({}, ok, { age: '30' })).spec.age, 30);
  ['looks like a teen', 'a schoolgirl', '17 years old', 'barely legal', 'my stepsister', 'loves sex', 'a high schooler'].forEach(function (about) {
    assert.equal(readSpec(Object.assign({}, ok, { about })).wrong, 'about', about);
  });
  assert.equal(readSpec(Object.assign({}, ok, { likes: ['Tea', 'nudes'] })).wrong, 'likes');
  assert.equal(readSpec(Object.assign({}, ok, { name: '12<3' })).wrong, 'name');
  assert.equal(readSpec(null).wrong, 'name');
});

test('a friend who starts talking earns both of them extra messages, and opening the link does not', async function () {
  const s = await site();
  const code = (await s.me.call('GET', '/me')).body.me.invite;
  const friend = s.visitor(); friend.n = 2;
  await friend.start(code);
  assert.equal((await s.me.call('GET', '/me')).body.me.cap, 30);
  const thanked = (await friend.say('hello')).body;
  assert.equal(thanked.left, 49, 'what is left already has the gift in it');
  assert.deepEqual(thanked.bonus, { messages: 20, days: 7 });
  assert.equal((await friend.say('and again')).body.bonus, undefined);
  assert.equal((await friend.call('GET', '/me')).body.me.cap, 50);
  assert.equal((await s.me.call('GET', '/me')).body.me.cap, 50);
  s.clock.at = new Date('2026-12-30T10:00:00Z');
  assert.equal((await s.me.call('GET', '/me')).body.me.cap, 30);
});

test('a private code brings chats and plan to another device, and a wrong one brings nothing', async function () {
  const s = await site();
  await s.me.say('I have a dog called Biscuit'); await s.me.plan('plus');
  const code = (await s.me.call('POST', '/backup', {})).body.code;
  assert.match(code, /^([A-Z0-9]{5}-){3}[A-Z0-9]{5}$/);
  assert.equal((await s.me.call('GET', '/me')).body.me.account, true);
  const other = s.visitor();
  assert.equal((await other.call('POST', '/restore', { code: 'AAAAA-AAAAA-AAAAA-AAAAA' })).status, 404);
  const back = (await other.call('POST', '/restore', { code: code.toLowerCase().replace(/-/g, ' ') })).body;
  assert.equal(back.me.plan, 'plus');
  other.token = back.token;
  assert.match((await other.say('what is my dog called?')).body.messages.pop().body, /Biscuit/);
});

test('cancelling takes one step, keeps the plan to its end, and never claims what it has not done', async function () {
  const s = await site();
  assert.equal((await s.me.call('POST', '/cancel', {})).status, 409);
  await s.me.plan('plus');
  let me = (await s.me.call('POST', '/cancel', { reason: 'Testing' })).body.me;
  assert.equal(me.cancelled, true);
  assert.equal(me.plan, 'plus');
  assert.ok(me.until);
  me = (await s.me.call('POST', '/resume', {})).body.me;
  assert.equal(me.cancelled, false);
  // Somebody paying: the payment service is told first, and a failure is not a success.
  const told = [];
  for (const renew of [undefined, async function () { throw new Error('down'); }, async function (id, on) { told.push(on); }]) {
    const p = await site({ parts: { shop: { mode: 'live', renew } } });
    const id = (await p.base.whoIs(new Request('https://x/', { headers: { authorization: 'Bearer ' + p.me.token } }))).id;
    await p.base.setPlan(id, 'plus', p.clock.at.getTime() / 1000 + 86400, 'cus_1');
    const res = await p.me.call('POST', '/cancel', {});
    assert.equal((await p.me.call('GET', '/me')).body.me.cancelled, res.status === 200);
    assert.equal(res.status, told.length ? 200 : 503);
    if (res.status !== 200) assert.equal((await p.me.call('POST', '/delete', { sure: true })).status, 409, 'nor can they be deleted while still paying');
    else assert.equal((await p.me.call('POST', '/resume', {})).body.me.cancelled, false);
  }
  assert.deepEqual(told, [false, true]);
});

test('deleting removes everything, and only when asked plainly', async function () {
  const s = await site();
  await s.me.say('hello');
  assert.equal((await s.me.call('POST', '/delete', {})).status, 400);
  assert.equal((await s.me.call('POST', '/delete', { sure: true })).status, 200);
  assert.equal((await s.me.call('GET', '/me')).status, 401);
  assert.equal(s.db.tables.messages.length, 0);
});

test('a message can be reported, and the owner sees it and nothing else anybody wrote', async function () {
  const s = await site();
  const said = (await s.me.say('hello, this is private')).body.messages;
  const theirs = said[said.length - 1];
  assert.equal((await s.me.call('POST', '/report', { with: WITH, message: theirs.id, reason: 'nonsense' })).status, 400);
  assert.equal((await s.me.call('POST', '/report', { with: WITH, message: theirs.id, reason: 'hurtful', details: 'Rude' })).status, 200);
  assert.equal((await s.me.call('GET', '/owner')).status, 404);
  assert.equal((await s.me.call('POST', '/owner/plan', { plan: 'action' })).status, 404);
  const code = 'ABCDEFGHJKMNPQRSTVWX';
  s.db.tables.settings.set('owner_code', { hash: await s.sha256('owner:' + code) });
  assert.equal((await s.me.call('POST', '/owner/claim', { code: 'AAAAAAAAAAAAAAAAAAAA' })).status, 404);
  assert.equal((await s.me.call('POST', '/owner/claim', { code: 'abcde-fghjk-mnpqr-stvwx' })).status, 200);
  const seen = (await s.me.call('GET', '/owner?days=7')).body;
  assert.equal(seen.reports[0].body, theirs.body);
  assert.equal(seen.steps.start, 1);
  assert.equal(seen.stepPeople.first_message, 1);
  assert.equal(JSON.stringify(seen).includes('this is private'), false);
  await s.me.call('POST', '/waitlist', { email: 'sam@example.com', plan: 'plus' });
  assert.equal((await s.me.call('GET', '/owner/waitlist')).body.waitlist[0].email, 'sam@example.com');
  assert.equal((await s.visitor().call('GET', '/owner/waitlist')).status, 401);
  assert.equal((await s.me.call('POST', '/owner/report', { id: seen.reports[0].id })).status, 200);
  assert.equal((await s.me.call('POST', '/owner/plan', { plan: 'action' })).body.me.plan, 'action');
});

test('the waiting list takes an email and a plan, and counts one person once', async function () {
  const s = await site({ stranger: true });
  for (const email of ['nope', 'a@b', 'a b@c.com', '<x>@y.com']) assert.equal((await s.me.call('POST', '/waitlist', { email, plan: 'plus' })).status, 400, email);
  assert.equal((await s.me.call('POST', '/waitlist', { email: 'Sam@Example.com', plan: 'free' })).status, 400);
  assert.equal((await s.me.call('POST', '/waitlist', { email: 'Sam@Example.com', plan: 'plus' })).status, 200);
  assert.equal((await s.me.call('POST', '/waitlist', { email: 'sam@example.com', plan: 'action' })).status, 200);
  assert.deepEqual([...s.db.tables.waitlist.values()].map(function (w) { return w.email + ':' + w.plan; }), ['sam@example.com:action']);
});

test('what does not belong is refused in a word, and a fault says nothing about itself', async function () {
  const s = await site();
  assert.equal((await s.me.call('POST', '/chat', '{')).body.error, 'body');
  assert.equal((await s.me.call('POST', '/chat', '[]')).body.error, 'body');
  assert.equal((await s.me.call('POST', '/chat', { with: WITH, text: 'x'.repeat(801) })).body.error, 'text');
  assert.equal((await s.me.call('POST', '/chat', 'x'.repeat(9000))).status, 413);
  for (const uid of ['../../etc/passwd', 'demo-you', 'nobody-here', '', null, 7]) assert.ok([400, 404].includes((await s.me.call('POST', '/chat', { with: uid, text: 'hi' })).status), String(uid));
  assert.equal((await s.me.call('GET', '/nothing')).status, 404);
  assert.equal((await s.me.call('POST', '/event', { name: 'anything' })).status, 400);
  assert.equal((await s.me.call('GET', '/toString')).status, 404);
  s.db.rpc = async function () { throw new Error('secret detail'); };
  const down = await s.me.call('GET', '/me');
  assert.equal(down.status, 503);
  assert.deepEqual(down.body, { error: 'failed' });
  assert.equal(down.headers.get('cache-control'), 'no-store');
});

test('a reply that could not be saved gives the message back', async function () {
  const s = await site();
  const rpc = s.db.rpc;
  s.db.rpc = async function (name, args) { if (name === 'say') throw new Error('full'); return rpc(name, args); };
  assert.equal((await s.me.say('hello')).status, 503);
  s.db.rpc = rpc;
  assert.equal((await s.me.call('GET', '/me')).body.me.left, 30);
});

test('the daily call proves the database is there and clears out visitors who never spoke', async function () {
  const s = await site();
  const quiet = s.visitor(); await quiet.start();
  const kept = s.visitor(); await kept.start(); await kept.call('POST', '/backup', {});
  await s.me.say('hello');
  assert.deepEqual((await s.me.call('GET', '/health')).body, { ok: true, build: 'dev', chat: 'simple', selling: false, place: false, plans: s.PLANS });
  s.clock.at = new Date('2027-03-01T10:00:00Z');
  assert.deepEqual((await s.me.call('GET', '/daily')).body, { ok: true, swept: true });
  assert.equal((await s.me.call('GET', '/daily')).body.swept, false);
  assert.equal((await quiet.call('GET', '/me')).status, 401);
  assert.equal((await kept.call('GET', '/me')).status, 200);
  assert.equal((await s.me.call('GET', '/me')).status, 200);
});

test('photos and payments answer under the same roof', async function () {
  const s = await site({ parts: { more: { 'POST /photo': async function () { return new Response('{"ok":1}', { status: 200 }); } } } });
  assert.deepEqual((await s.me.call('POST', '/photo', {})).body, { ok: 1 });
  assert.equal((await s.me.call('GET', '/photo')).status, 404);
  // The two ways in: by Vercel's rewrite and by the function's own address.
  for (const path of ['/api/health', '/functions/v1/api/health', '/api', '/functions/v1/api/']) {
    assert.equal((await (await s.handle(new Request('https://x' + path))).json()).ok, true, path);
  }
});

test('a photo sent in a chat is still there after a reload, and what is left of the day is not kept with it', async function () {
  const sent = { url: '/api/photo?k=1', companion: WITH, caption: 'At the lake', alt: 'Rin at the lake', left: 4 };
  const s = await site({ parts: { more: { 'POST /photo': async function () { return new Response(JSON.stringify(sent), { status: 200 }); } } } });
  await s.me.say('hello');
  assert.deepEqual((await s.me.call('POST', '/photo', {})).body, sent);
  const last = (await s.me.call('POST', '/open', { with: WITH })).body.thread.messages.pop();
  assert.deepEqual([last.who, last.kind, last.body, last.meta], ['them', 'photo', 'At the lake', { url: sent.url, companion: WITH, caption: 'At the lake', alt: sent.alt }]);
});

test('where companions are not offered nothing talks, and everything needed to leave still works', async function () {
  const s = await site({ parts: { more: { 'POST /photo': async function () { return new Response('{}'); }, 'POST /checkout': async function () { return new Response('{}'); } } } });
  await s.me.say('hello');
  s.clock.at = new Date('2027-01-02T10:00:00Z');
  s.me.headers = { 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'NY' };
  for (const path of ['/start', '/open', '/chat', '/date', '/companions', '/photo', '/checkout']) {
    const got = await s.me.call('POST', path, { adult: true, with: WITH, text: 'hi' });
    assert.deepEqual([got.status, got.body.error], [451, 'where'], path);
  }
  const chats = (await s.me.call('GET', '/chats')).body.chats;
  assert.equal(chats.length, 1);
  assert.notEqual(chats[0].dailyOn, '2027-01-02');
  assert.equal((await s.me.call('GET', '/export')).status, 200);
  assert.equal((await s.me.call('POST', '/backup', {})).status, 200);
  assert.equal((await s.me.call('POST', '/cancel', {})).status, 409);
  assert.equal((await s.me.call('POST', '/delete', { sure: true })).status, 200);
  // A state further along the same coast is as it was.
  s.me.headers['x-vercel-ip-country-region'] = 'NJ';
  await s.me.start();
  assert.equal((await s.me.say('hello')).status, 200);
});

test('health, health and nothing about the person: what a memory may not hold', async function () {
  const { learn } = await import('../server/remember.mjs');
  const now = new Date('2026-12-22T10:00:00Z');
  const facts = function (t) { return learn(t, now).facts.map(function (f) { return f.fact; }); };
  [['I have a job interview tomorrow', 'you have a job interview on Wednesday'], ['remember that my mum hates surprises', 'your mum hates surprises'],
    ['my sister Emma is visiting', 'your sister is called Emma'], ['I live in Brisbane and it is hot', 'you live in Brisbane'], ['I can\'t stand coriander', "you can't stand coriander"]
  ].forEach(function (c) { assert.deepEqual(facts(c[0]), [c[1]], c[0]); });
  ['I love my therapist', 'remember I have depression', 'remember my password is hunter2', 'I like going to church', 'remember my card is 4242424242424242',
    'I love you', 'do I like jazz?', 'I would like a coffee', "I'm tired", 'I love it when you say that'].forEach(function (t) { assert.deepEqual(facts(t), [], t); });
});
