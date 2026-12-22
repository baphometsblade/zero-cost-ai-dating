/* ==========================================================================
   Zero Cost AI Dating — the server

   One function answering everything under /api/. The page is never believed
   about who somebody is, what plan they are on or what they have used: it
   sends a token and words, and this decides the rest.

     GET  /health            is it up, which build, can it talk
     POST /start             { adult, invite } -> a token: one tap, no sign-up
     GET  /me                plan, allowance, invite code
     POST /me                { name }
     GET  /chats             every conversation; today's messages arrive here
     POST /open              { with } -> the conversation, started if it is new
     GET  /chat              ?with=&before= -> older messages
     POST /chat              { with, text, sent } -> the reply. The same `sent`
                             again is answered with what was said the first time
     POST /date              { with, date } starts one, { with, option, step } answers
     POST /memory            { with, id, fact } changes one, fact null forgets it
     POST /forget            { with } forgets the whole conversation
     POST /report            { with, message, reason, details }
     POST /adult             "I typed that wrong, I am 18 or over"
     GET  /companions        the ones they made; POST makes one
     POST /companions/delete { uid }
     POST /cancel, /resume   the plan stops at its end date, or carries on
     POST /backup            a private code; POST /restore { code } uses one
     POST /waitlist          { email, plan, key }
     POST /event             { name } off a closed list
     GET  /export            everything held about them; POST /delete removes it
     GET  /owner             totals; also /owner/waitlist, /owner/claim, /owner/report, /owner/plan
     anything in `more`      photos and payments, which have files of their own
   ========================================================================== */

import { sha256, randomCode, mayCorrect } from './base.mjs';
import { typed, check, saysUnder18, asksIfAi, CRISIS_NOTE, HARMED_NOTE, DECLINES } from './filter.mjs';
import { learn, lost } from './remember.mjs';
import { speak, opening, daily } from './voice.mjs';
import { messagesFor, estimate } from './brain.mjs';
import { readSpec, voiceOf } from './made.mjs';
import { dates, begin, choose } from './scenes.mjs';
import { closedHere, refuseHere } from './where.mjs';

/** Not offered where companions are closed (where.mjs). Everything else is: leaving, deleting and taking a copy are for everybody. */
const COMPANY = ['POST /start', 'POST /open', 'POST /chat', 'POST /date', 'POST /companions', 'POST /photo', 'POST /checkout'];

/** What each plan comes with. The page is told these; it never decides them. */
export const PLANS = {
  free: { messages: 30, memories: 15, daily: 1, made: 1 },
  plus: { messages: 300, memories: 40, daily: 5, made: 5 },
  action: { messages: 1000, memories: 60, daily: 12, made: 20 }
};
/** Extra messages a day for both sides of an invitation, and for how long. */
export const INVITE = { messages: 20, days: 7 };
/** Neurons all chat together may use in a day. Photos have 6,000 of the 10,000. */
export const CHAT_NEURONS_PER_DAY = 3000;
/**
 * What one address may do in a day on the free plan, whoever it says it is,
 * and what everybody arriving through the same machine may. Starting again as
 * somebody new costs nothing, so a cap for each person is not one by itself.
 */
const SHARES = { say: [600, 20000], ai: [60, 2000] };
/** Answers to somebody in danger that are kept in a day. They are given however many there are. */
const HELP_KEPT = 30;

const TEXT_MAX = 800;
const BODY_MAX = 8192;
const REMIND_MS = 3 * 60 * 60 * 1000;
/** How long an answer about age waits for the payment service. */
const AGE_WAIT_MS = 3000;
const UID = /^[a-z0-9-]{2,60}$/;
const REASONS = ['sexual', 'hurtful', 'underage', 'dangerous', 'wrong', 'other'];
/** Steps the page may count. The rest are counted here, where they happen. */
const SENT = /^[A-Za-z0-9]{8,40}$/;
const PAGE_EVENTS = ['landing', 'browse', 'profile', 'plans', 'offer'];

const json = function (status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
};

/** Thrown to answer straight away from anywhere inside a handler. */
class Stop extends Error {
  constructor(status, error, more) { super(error); this.answer = [status, Object.assign({ error }, more)]; }
}

/**
 * @param {Object} parts
 * @param {Object} parts.base     from makeBase
 * @param {{rpc: Function}} parts.db
 * @param {{ready: boolean, reply: Function}} parts.brain
 * @param {Function} parts.voiceFile (uid) -> one voices/<uid>.json, or null
 * @param {Object<string, Function>} [parts.more] 'POST /photo' -> handler(request)
 * @param {{mode: string, reachable: boolean, renew: Function, closePages: Function}} [parts.shop]
 *                                  as createPayments returns. Left out, nothing is on sale
 * @param {string} [parts.build]
 * @param {Function} [parts.now]
 * @param {Function} [parts.random]
 * @param {Function} [parts.log]
 */
export function createApp(parts) {
  const { base, db, brain, voiceFile } = parts;
  const shop = parts.shop || { mode: 'off' };
  const selling = shop.mode === 'live';
  const more = parts.more || {};
  const now = parts.now || function () { return new Date(); };
  const random = parts.random || Math.random;
  const log = parts.log || function (line) { console.error(line); };

  const today = function () { return now().toISOString().slice(0, 10); };
  const dayNumber = function () { return Math.floor(now().getTime() / 86400000); };
  const count = function (name, id) { return db.rpc('note_event', { p_name: name, p_person: id || null }).catch(function (err) { log('[event] ' + err.message); }); };

  async function body(request) {
    const sent = await request.text();
    if (sent.length > BODY_MAX) throw new Stop(413, 'size');
    try {
      // Half a character, or the one Postgres cannot hold, is legal JSON and
      // would fail much later, when a reply had been paid for.
      const read = JSON.parse(sent || '{}', function (k, v) { return typeof v === 'string' ? v.toWellFormed().replace(/\u0000/g, '') : v; });
      if (read && typeof read === 'object' && !Array.isArray(read)) return read;
    } catch (err) { /* answered below */ }
    throw new Stop(400, 'body');
  }

  async function person(request) {
    const who = await base.whoIs(request);
    if (!who) throw new Stop(401, 'who');
    return who;
  }

  /** Close the chats, and say whether that can be put right. `said` is what saysUnder18 made of it. */
  async function closeForAge(who, said) {
    const sure = said === 'stated';
    await db.rpc('set_age_stop', { p_person: who.id, p_stop: true, p_sure: sure });
    await count('age_stop', who.id);
    const may = mayCorrect({ ageSure: sure, ageCleared: who.ageCleared });
    if (mustAsk(who)) await stopPaying(who, may);
    return { mayCorrect: may };
  }

  /**
   * Somebody under 18 cannot pay: no page they have open can be paid on, and
   * once it is said for good what they already pay for is not charged again.
   * Their answer is about their age, and is not kept back for this.
   */
  async function stopPaying(who, may) {
    let timer;
    const late = new Promise(function (go, no) { timer = setTimeout(function () { no(new Error('no answer yet')); }, AGE_WAIT_MS); });
    try {
      await Promise.race([may ? shop.closePages(who.id) : shop.renew(who.id, false), late]);
    } catch (err) {
      log('[age] ' + who.id + ' says they are under 18, and ' + (may ? 'a payment page they have open could not be closed: ' : 'what they pay for could not be stopped. End it in Stripe: ') + err.message);
    } finally { clearTimeout(timer); }
  }

  /** A person who may chat: known, and not somebody who said they are under 18. */
  async function adult(request) {
    const who = await person(request);
    if (who.ageStop) throw new Stop(403, 'age', { mayCorrect: mayCorrect(who) });
    return who;
  }

  /** Cheap things are still counted, so one browser cannot fill the tables. */
  async function within(id, what, cap) {
    if (!(await db.rpc('address_ok', { p_address: await sha256('p:' + today() + ':' + id), p_what: what, p_cap: cap }))) throw new Stop(429, 'slow');
  }

  /** The free plan's share for one address. Paid plans have their own numbers and no other. */
  async function share(request, who, what) {
    return who.plan !== 'free' || base.addressOk(request, what, SHARES[what][0], SHARES[what][1]);
  }

  /** The companion a page named: one of ours, or one this person made. */
  async function companion(who, uid) {
    if (typeof uid !== 'string' || !UID.test(uid)) throw new Stop(400, 'with');
    if (uid.startsWith('made-')) {
      const mine = (await db.rpc('my_companions', { p_person: who.id })).find(function (m) { return m.uid === uid; });
      if (!mine) throw new Stop(404, 'with');
      return voiceOf(uid, mine.spec);
    }
    const voice = await voiceFile(uid);
    if (!voice) throw new Stop(404, 'with');
    return voice;
  }

  const capOf = function (who) { return PLANS[who.plan].messages + (who.bonus || 0); };

  async function meOf(who) {
    const used = await base.usedToday({ id: who.id, kind: 'chat' });
    const cap = capOf(who);
    return {
      name: who.name, plan: who.plan, until: who.until, cancelled: who.cancelled, owing: who.owing, given: who.given, paying: who.paying, owner: who.owner, account: who.account,
      invite: who.invite, bonus: who.bonus, bonusUntil: who.bonusUntil, ageStop: who.ageStop,
      cap, left: Math.max(0, cap - used), limits: PLANS[who.plan], plans: PLANS, inviteGives: INVITE, selling, chat: brain.ready ? 'ai' : 'simple'
    };
  }

  /**
   * Whether the payment service has to be asked before anybody is told that
   * nothing more is charged. With its key taken out, that is only somebody it
   * last said it could still charge: one who never paid is not kept waiting.
   */
  const mustAsk = function (who) { return who.paying && (shop.reachable || who.charging); };

  /** What it holds now that it has been asked, which can be a month ahead of its last message. */
  async function keepPlan(who, there) {
    const { plan, until, ...more } = there.now;
    await base.setPlan(who.id, plan, until, null, more);
  }

  async function renew(who, on) {
    try { return await shop.renew(who.id, on); } catch (err) {
      log('[renew] ' + err.message);
      throw new Stop(503, 'payments');
    }
  }

  const reminder = function (voice) {
    return { who: 'them', kind: 'note', body: voice.name + ' is an AI character, not a person. Nobody is typing these replies.', meta: { card: 'ai' } };
  };
  /** New York and Washington want this said at the start and every three hours of talking. It is said to everybody. */
  function needsReminder(messages) {
    const last = messages.filter(function (m) { return m.kind === 'note' && m.meta && m.meta.card === 'ai'; }).pop();
    return !last || now().getTime() - new Date(last.at).getTime() >= REMIND_MS;
  }

  const say = function (who, voice, messages) { return db.rpc('say', { p_person: who.id, p_companion: voice.uid, p_messages: messages }); };
  const view = function (who, uid, before, limit) { return db.rpc('thread_view', { p_person: who.id, p_companion: uid, p_before: before || null, p_limit: limit || 60 }); };

  async function dailyFor(who, voice, thread) {
    if (!(await db.rpc('claim_daily', { p_person: who.id, p_companion: voice.uid, p_day: today() }))) return false;
    const line = daily(voice, dayNumber(), thread.memories || [], who.name);
    await say(who, voice, [{ who: 'them', kind: 'daily', body: line, meta: null }]);
    return true;
  }

  /** Take one message from the day's allowance, or say which allowance is gone. */
  async function take(who, cost, siteCap) {
    const entry = await base.spend({ id: who.id, kind: 'chat', units: 1, cost, personCap: capOf(who), siteCap });
    if (!entry.ok && entry.why === 'person') {
      await count('limit', who.id);
      const midnight = new Date(now()); midnight.setUTCHours(24, 0, 0, 0);
      throw new Stop(429, 'day', { cap: capOf(who), plan: who.plan, resets: midnight.toISOString(), selling, plans: PLANS });
    }
    return entry;
  }

  /**
   * Something was said to a companion: a message or a date's answer. Counts the
   * first in each chat, and thanks whoever invited this person if nobody has.
   * It is said and saved by now, so a thank-you that fails takes nothing back.
   * @returns {Promise<boolean>} whether both were given their extra messages
   */
  async function spoke(who, thread) {
    if (!thread.turns) await count('first_message', who.id);
    if (!who.invited) return false;
    return db.rpc('thank_inviter', { p_person: who.id, p_units: INVITE.messages, p_days: INVITE.days })
      .catch(function (err) { log('[invite] ' + err.message); return false; });
  }

  /**
   * What was answered to a message that has been here before, or null. A
   * connection that drops after the work is done leaves the page not knowing,
   * and it sends the same thing again; so, by itself, does a browser.
   */
  function saidBefore(thread, id) {
    const at = id ? thread.messages.findIndex(function (m) { return m.who === 'you' && m.meta && m.meta.sent === id; }) : -1;
    if (at === -1) return null;
    const next = thread.messages.findIndex(function (m, i) { return i > at && m.who === 'you'; });
    return thread.messages.slice(at, next === -1 ? undefined : next);
  }

  const routes = {
    'GET /health': async function (request) {
      // `place`: whether Vercel's word on where a visitor is got this far, which
      // where.mjs depends on. Never what it said.
      return json(200, { ok: true, build: parts.build || 'dev', chat: brain.ready ? 'ai' : 'simple', selling, place: request.headers.has('x-vercel-ip-country'), plans: PLANS });
    },

    // Asked for once a day by vercel.json: it proves the database answers,
    // clears out what is past keeping, and stops a quiet project being paused.
    // Anybody may ask. It tells them nothing, and clears out once a day at most.
    'GET /daily': async function () { return json(200, { ok: true, swept: await db.rpc('sweep') }); },

    'POST /start': async function (request) {
      const sent = await body(request);
      if (sent.adult !== true) throw new Stop(400, 'adult');
      if (!(await base.addressOk(request, 'start', 20, 2000))) throw new Stop(429, 'slow');
      const token = randomCode(40);
      const invite = typeof sent.invite === 'string' && /^[A-Z0-9]{8}$/.test(sent.invite) ? sent.invite : null;
      const id = await db.rpc('start_person', { p_token_hash: await sha256(token), p_invite_code: randomCode(8), p_invited_by_code: invite });
      await count('start', id);
      if (invite) await count('invited', id);
      const who = await db.rpc('who_is', { p_token_hash: await sha256(token) });
      return json(200, { token, me: await meOf(who) });
    },

    'GET /me': async function (request) { return json(200, { me: await meOf(await person(request)) }); },

    'POST /me': async function (request) {
      const who = await person(request);
      const sent = await body(request);
      const name = typeof sent.name === 'string' ? sent.name.normalize('NFKC').replace(/[^\p{L}\p{N} '.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
      if (name && check(name)) throw new Stop(400, 'name');
      await db.rpc('set_name', { p_person: who.id, p_name: name });
      return json(200, { me: await meOf(Object.assign({}, who, { name: name || null })) });
    },

    'GET /chats': async function (request) {
      const who = await adult(request);
      let chats = await db.rpc('chats_view', { p_person: who.id });
      const had = chats.filter(function (c) { return c.dailyOn === today(); }).length;
      const due = closedHere(request.headers, now().getTime()) ? [] : chats.filter(function (c) { return c.dailyOn !== today() && String(c.at).slice(0, 10) < today(); }).slice(0, Math.max(0, PLANS[who.plan].daily - had));
      for (const c of due) {
        try {
          const voice = await companion(who, c.with);
          await dailyFor(who, voice, await view(who, c.with, null, 1));
        } catch (err) { if (!(err instanceof Stop)) throw err; }
      }
      if (due.length) chats = await db.rpc('chats_view', { p_person: who.id });
      return json(200, { chats, me: await meOf(who) });
    },

    'POST /open': async function (request) {
      const who = await adult(request);
      const voice = await companion(who, (await body(request)).with);
      await within(who.id, 'open', 400);
      let thread = await view(who, voice.uid);
      if (!thread.messages.length) {
        await say(who, voice, [reminder(voice), { who: 'them', kind: 'chat', body: opening(voice, random), meta: null }]);
        await count('open', who.id);
        thread = await view(who, voice.uid);
      } else if (needsReminder(thread.messages)) {
        await say(who, voice, [reminder(voice)]);
        thread = await view(who, voice.uid);
      }
      return json(200, { thread, dates: dates(who.plan), me: await meOf(who) });
    },

    'GET /chat': async function (request) {
      const who = await adult(request);
      const q = new URL(request.url).searchParams;
      const uid = q.get('with') || '';
      const before = Number(q.get('before'));
      if (!UID.test(uid) || !Number.isSafeInteger(before) || before < 1) throw new Stop(400, 'with');
      return json(200, { messages: (await view(who, uid, before, 60)).messages });
    },

    'POST /chat': async function (request) {
      const who = await adult(request);
      const sent = await body(request);
      const text = typed(sent.text);
      if (!text || text.length > TEXT_MAX) throw new Stop(400, 'text', { max: TEXT_MAX });
      const voice = await companion(who, sent.with);
      const id = typeof sent.sent === 'string' && SENT.test(sent.sent) ? sent.sent : null;
      const yours = { who: 'you', kind: 'chat', body: text, meta: id ? { sent: id } : null };
      // Kept in the chat, and never part of what a model is given later either.
      const held = Object.assign({}, yours, { meta: Object.assign({ held: true }, yours.meta) });
      const verdict = check(text);

      if (verdict === 'age') throw new Stop(403, 'age', await closeForAge(who, saysUnder18(text)));

      const thread = await view(who, voice.uid);
      const before = saidBefore(thread, id);
      if (before) {
        const reply = before[before.length - 1];
        return json(200, { messages: before, me: await meOf(who), mode: reply.kind === 'note' ? 'note' : (reply.meta && reply.meta.mode) || 'simple' });
      }
      const first = thread.messages.some(function (m) { return m.kind === 'note'; }) && !needsReminder(thread.messages) ? [] : [reminder(voice)];

      if (verdict === 'crisis' || verdict === 'harmed') {
        // Never counted against the day's messages, never sent to a model, and
        // never refused: not for how many times, and not because saving failed.
        const lines = first.concat([held, { who: 'them', kind: 'note', body: verdict === 'crisis' ? CRISIS_NOTE : HARMED_NOTE, meta: { card: verdict } }]);
        let saved = null;
        try {
          if (await db.rpc('address_ok', { p_address: await sha256('p:' + today() + ':' + who.id), p_what: 'help', p_cap: HELP_KEPT })) saved = await say(who, voice, lines);
        } catch (err) { log('[help] ' + err.message); }
        const answer = { messages: saved || lines.map(function (m) { return Object.assign({ id: null, at: now().toISOString() }, m); }), mode: 'note' };
        try {
          await count(verdict);
          // "I'm 15 and I want to die" is both. The help comes first and stays.
          const young = saysUnder18(text);
          if (young) answer.age = await closeForAge(who, young);
          answer.me = await meOf(Object.assign({}, who, { ageStop: Boolean(young) }));
        } catch (err) { log('[help] ' + err.message); }
        return json(200, answer);
      }

      // Counted here and not at the top, so that nobody who needs the lines
      // above is refused them for sharing an address with somebody busy.
      if (!(await share(request, who, 'say'))) throw new Stop(429, 'slow');

      if (verdict) {
        const entry = await take(who, 0, null);
        const lines = DECLINES[verdict];
        const saved = await say(who, voice, first.concat([held, { who: 'them', kind: 'chat', body: lines[Math.floor(random() * lines.length)], meta: { declined: verdict } }]));
        await count('declined');
        const thanked = await spoke(who, thread);
        return json(200, { messages: saved, left: entry.left + (thanked ? INVITE.messages : 0), mode: 'simple', bonus: thanked ? INVITE : undefined });
      }

      const learned = learn(text, now());
      learned.facts = lost(text, thread.memories).concat(learned.facts).slice(0, 3);
      const memories = learned.facts.concat(thread.memories.filter(function (m) { return !learned.facts.some(function (f) { return f.slot === m.slot; }); }));
      const given = { voice, text, history: thread.messages, name: learned.name || who.name, memories: thread.memories, learned, random, plan: who.plan };
      let entry = null;
      // Whether it is a person is answered in words written for it, never by a model.
      if (brain.ready && !asksIfAi(text) && await share(request, who, 'ai')) {
        entry = await take(who, estimate(messagesFor(Object.assign({}, given, { memories }))), CHAT_NEURONS_PER_DAY);
      }
      // No key, or a free allowance for today is gone: the simpler replies.
      const thinking = Boolean(entry && entry.ok);
      if (!thinking) entry = await take(who, 0, null);
      let paid = 0;

      try {
        let line = null;
        let intent = null;
        if (thinking) {
          const answer = await brain.reply(Object.assign({}, given, { memories }));
          paid = answer.neurons;
          await base.settle(entry.entryId, paid);
          line = answer.body;
        }
        const mode = line ? 'ai' : 'simple';
        if (!line) { const spoken = speak(given); line = spoken.body; intent = spoken.intent; }
        const cap = PLANS[who.plan].memories;
        for (const f of learned.facts) await db.rpc('remember', { p_person: who.id, p_companion: voice.uid, p_slot: f.slot, p_fact: f.fact, p_cap: cap });
        if (learned.name && learned.name !== who.name) await db.rpc('set_name', { p_person: who.id, p_name: learned.name });
        const saved = await say(who, voice, first.concat([yours, { who: 'them', kind: 'chat', body: line, meta: { mode } }]));
        const thanked = await spoke(who, thread);
        return json(200, {
          messages: saved, left: entry.left + (thanked ? INVITE.messages : 0), mode, intent, bonus: thanked ? INVITE : undefined,
          remembered: learned.facts.map(function (f) { return f.fact; }).concat(learned.name && learned.name !== who.name ? ['you go by ' + learned.name] : [])
        });
      } catch (err) {
        // A reply that was paid for is a message used, or something that never
        // saves could be sent until the whole day's allowance was gone.
        if (!paid) await base.refund(entry.entryId);
        throw err;
      }
    },

    'POST /date': async function (request) {
      const who = await adult(request);
      const sent = await body(request);
      const voice = await companion(who, sent.with);
      const thread = await view(who, voice.uid);
      const first = needsReminder(thread.messages) ? [reminder(voice)] : [];
      if (typeof sent.date === 'string') {
        if (!(await share(request, who, 'say'))) throw new Stop(429, 'slow');
        const started = begin(sent.date, who.plan, random);
        if (started.refused === 'unknown') throw new Stop(400, 'date');
        if (started.refused) { await count('limit', who.id); throw new Stop(403, 'plan', { needs: started.refused, selling }); }
        const entry = await take(who, 0, null);
        const saved = await say(who, voice, first.concat(started.says.map(function (s) { return { who: 'them', kind: 'scene', body: s.body, meta: s.meta }; })));
        await db.rpc('set_scene', { p_person: who.id, p_companion: voice.uid, p_scene: started.state });
        // They are looking at it: the line that starts a date is not an unread one.
        await view(who, voice.uid, null, 1);
        await count('date', who.id);
        return json(200, { messages: saved, scene: started.state, left: entry.left });
      }
      if (sent.stop === true) {
        await db.rpc('set_scene', { p_person: who.id, p_companion: voice.uid, p_scene: null });
        return json(200, { messages: [], scene: null });
      }
      // The step the page is showing. In another tab, or after an answer that
      // was lost on the way, the date can be further on than the page is.
      const behind = sent.step !== undefined && !(thread.scene && sent.step === thread.scene.at + 1);
      const took = behind ? null : choose(thread.scene, sent.option);
      if (!took) throw new Stop(409, 'option', { scene: thread.scene });
      if (!(await share(request, who, 'say'))) throw new Stop(429, 'slow');
      const entry = await take(who, 0, null);
      await db.rpc('set_scene', { p_person: who.id, p_companion: voice.uid, p_scene: took.state });
      const saved = await say(who, voice, first.concat([{ who: 'you', kind: 'scene', body: took.you, meta: null }],
        took.says.map(function (s) { return { who: 'them', kind: 'scene', body: s.body, meta: s.meta }; })));
      if (took.fact) await db.rpc('remember', { p_person: who.id, p_companion: voice.uid, p_slot: 'date-' + thread.scene.id, p_fact: took.fact, p_cap: PLANS[who.plan].memories });
      const thanked = await spoke(who, thread);
      return json(200, { messages: saved, scene: took.state, left: entry.left + (thanked ? INVITE.messages : 0), remembered: took.fact ? [took.fact] : [], bonus: thanked ? INVITE : undefined });
    },

    'POST /memory': async function (request) {
      const who = await person(request);
      const sent = await body(request);
      if (!Number.isSafeInteger(sent.id)) throw new Stop(400, 'id');
      if (sent.fact === null) {
        if (!(await db.rpc('drop_memory', { p_person: who.id, p_id: sent.id }))) throw new Stop(404, 'id');
        return json(200, { gone: sent.id });
      }
      const fact = typeof sent.fact === 'string' ? sent.fact.normalize('NFKC').replace(/[\u0000-\u001f<>{}]/g, ' ').replace(/\s+/g, ' ').trim() : '';
      if (fact.length < 3 || fact.length > 200 || check(fact)) throw new Stop(400, 'fact');
      const memory = await db.rpc('edit_memory', { p_person: who.id, p_id: sent.id, p_fact: fact });
      if (!memory) throw new Stop(404, 'id');
      return json(200, { memory });
    },

    'POST /forget': async function (request) {
      const who = await person(request);
      const uid = (await body(request)).with;
      if (typeof uid !== 'string' || !UID.test(uid)) throw new Stop(400, 'with');
      await db.rpc('clear_thread', { p_person: who.id, p_companion: uid });
      return json(200, { ok: true });
    },

    'POST /report': async function (request) {
      const who = await person(request);
      const sent = await body(request);
      if (typeof sent.with !== 'string' || !UID.test(sent.with)) throw new Stop(400, 'with');
      if (!REASONS.includes(sent.reason)) throw new Stop(400, 'reason');
      if (!(await base.addressOk(request, 'report', 20, 500))) throw new Stop(429, 'slow');
      const id = await db.rpc('file_report', {
        p_person: who.id, p_companion: sent.with, p_message: Number.isSafeInteger(sent.message) ? sent.message : null,
        p_reason: sent.reason, p_details: typeof sent.details === 'string' ? sent.details : ''
      });
      if (id === null) throw new Stop(409, 'report');
      return json(200, { ok: true });
    },

    'POST /adult': async function (request) {
      const who = await person(request);
      if ((await body(request)).adult !== true) throw new Stop(400, 'adult');
      if (who.ageStop && !(await db.rpc('set_age_stop', { p_person: who.id, p_stop: false }))) throw new Stop(403, 'age', { mayCorrect: false });
      return json(200, { me: await meOf(Object.assign({}, who, { ageStop: false })) });
    },

    'GET /companions': async function (request) {
      const who = await person(request);
      return json(200, { made: await db.rpc('my_companions', { p_person: who.id }), cap: PLANS[who.plan].made, plan: who.plan });
    },

    'POST /companions': async function (request) {
      const who = await adult(request);
      await within(who.id, 'make', 40);
      const read = readSpec(await body(request));
      if (read.wrong) throw new Stop(400, 'spec', { field: read.wrong });
      const made = await db.rpc('make_companion', { p_person: who.id, p_uid: 'made-' + randomCode(12).toLowerCase(), p_spec: read.spec, p_cap: PLANS[who.plan].made });
      if (!made) { await count('limit', who.id); throw new Stop(403, 'plan', { needs: who.plan === 'free' ? 'plus' : 'action', cap: PLANS[who.plan].made, plan: who.plan, selling }); }
      await count('made', who.id);
      return json(200, { made });
    },

    'POST /companions/delete': async function (request) {
      const who = await person(request);
      const uid = (await body(request)).uid;
      if (typeof uid !== 'string' || !(await db.rpc('drop_companion', { p_person: who.id, p_uid: uid }))) throw new Stop(404, 'with');
      return json(200, { ok: true });
    },

    'POST /cancel': async function (request) {
      const who = await person(request);
      const sent = await body(request);
      // The payment service first: "cancelled" must never be shown to somebody
      // who is still going to be charged. It is asked even when no plan is in
      // force here, because a declined card is tried for longer than that.
      const there = mustAsk(who) ? await renew(who, false) : { running: 0, ended: 0 };
      const plan = await db.rpc('cancel_plan', { p_person: who.id, p_reason: typeof sent.reason === 'string' ? sent.reason : null });
      if (!plan && !there.running && !there.ended) throw new Stop(409, 'free');
      if (there.running || there.ended) await keepPlan(who, there);
      await count('cancel', who.id);
      return json(200, { me: await meOf(await person(request)) });
    },

    'POST /resume': async function (request) {
      const who = await adult(request);
      if (who.paying && who.plan !== 'free' && !who.given) {
        const there = await renew(who, true);
        if (!there.running) throw new Stop(409, 'free');
        await keepPlan(who, there);
      }
      if (!(await db.rpc('resume_plan', { p_person: who.id }))) throw new Stop(409, 'free');
      return json(200, { me: await meOf(await person(request)) });
    },

    'POST /backup': async function (request) {
      const who = await person(request);
      await within(who.id, 'backup', 20);
      // Twenty letters is about ninety-eight bits: nobody guesses one.
      const code = randomCode(20);
      await db.rpc('set_backup', { p_person: who.id, p_token_hash: await sha256('backup:' + code) });
      await count('backup', who.id);
      return json(200, { code: code.match(/.{5}/g).join('-') });
    },

    'POST /restore': async function (request) {
      const sent = await body(request);
      const code = String(sent.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const token = randomCode(40);
      const id = code.length === 20 ? await db.rpc('use_backup', { p_backup_hash: await sha256('backup:' + code), p_token_hash: await sha256(token) }) : null;
      // Only wrong ones are counted: the right one must work however many
      // others were tried from the same address, and is far too long to guess.
      if (!id) throw (await base.addressOk(request, 'restore', 20, 2000)) ? new Stop(404, 'code') : new Stop(429, 'slow');
      return json(200, { token, me: await meOf(await db.rpc('who_is', { p_token_hash: await sha256(token) })) });
    },

    'POST /waitlist': async function (request) {
      const sent = await body(request);
      const email = typeof sent.email === 'string' ? sent.email.trim().toLowerCase() : '';
      if (email.length > 200 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z\u00a1-\uffff]{2,}$/.test(email)) throw new Stop(400, 'email');
      if (sent.plan !== 'plus' && sent.plan !== 'action') throw new Stop(400, 'plan');
      if (!(await base.addressOk(request, 'waitlist', 10, 1000))) throw new Stop(429, 'slow');
      const who = await base.whoIs(request);
      // Made up by a browser that has no token yet, and sent again when it does.
      const key = typeof sent.key === 'string' && /^[A-Za-z0-9]{20,64}$/.test(sent.key) ? await sha256('waitlist:' + sent.key) : null;
      await db.rpc('join_waitlist', { p_email: email, p_plan: sent.plan, p_person: who ? who.id : null, p_claim: key });
      await count('waitlist', who && who.id);
      return json(200, { ok: true });
    },

    'POST /event': async function (request) {
      const name = (await body(request)).name;
      if (!PAGE_EVENTS.includes(name)) throw new Stop(400, 'name');
      if (!(await base.addressOk(request, 'event', 300, 20000))) throw new Stop(429, 'slow');
      const who = await base.whoIs(request);
      await count(name, who && who.id);
      return json(200, { ok: true });
    },

    'GET /export': async function (request) {
      const who = await person(request);
      return json(200, await db.rpc('export_person', { p_person: who.id }));
    },

    'POST /delete': async function (request) {
      const who = await person(request);
      if ((await body(request)).sure !== true) throw new Stop(400, 'sure');
      // Deleting somebody who is still being charged would leave them unable to stop it.
      if (shop.reachable && who.charging && who.plan !== 'free' && !who.cancelled) throw new Stop(409, 'cancel');
      // And what is written here is not proof that nobody is.
      if (mustAsk(who)) await renew(who, false);
      await db.rpc('delete_person', { p_person: who.id });
      return json(200, { ok: true });
    },

    'GET /owner': async function (request) {
      const who = await person(request);
      if (!who.owner) throw new Stop(404, 'path');
      const days = Number(new URL(request.url).searchParams.get('days')) || 30;
      return json(200, Object.assign(await db.rpc('owner_view', { p_days: Math.trunc(days) }), { chat: brain.ready ? 'ai' : 'simple', neurons: CHAT_NEURONS_PER_DAY, selling, plan: who.plan }));
    },

    'GET /owner/waitlist': async function (request) {
      if (!(await person(request)).owner) throw new Stop(404, 'path');
      return json(200, { waitlist: await db.rpc('owner_waitlist') });
    },

    'POST /owner/claim': async function (request) {
      const who = await person(request);
      const code = String((await body(request)).code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!(await base.addressOk(request, 'claim', 10, 200))) throw new Stop(429, 'slow');
      if (code.length !== 20 || !(await db.rpc('claim_owner', { p_person: who.id, p_code_hash: await sha256('owner:' + code) }))) throw new Stop(404, 'code');
      return json(200, { ok: true });
    },

    'POST /owner/report': async function (request) {
      const who = await person(request);
      if (!who.owner) throw new Stop(404, 'path');
      const id = (await body(request)).id;
      if (!Number.isSafeInteger(id) || !(await db.rpc('close_report', { p_id: id }))) throw new Stop(404, 'id');
      return json(200, { ok: true });
    },

    /** The owner can put themselves, and only themselves, on a plan for a month to see it. */
    'POST /owner/plan': async function (request) {
      const who = await person(request);
      if (!who.owner) throw new Stop(404, 'path');
      const plan = (await body(request)).plan;
      if (!Object.hasOwn(PLANS, plan)) throw new Stop(400, 'plan');
      if (who.charging || (who.plan !== 'free' && !who.given)) throw new Stop(409, 'payments');
      const until = plan === 'free' ? null : new Date(now().getTime() + 30 * 86400000).toISOString();
      await db.rpc('set_plan', { p_person: who.id, p_plan: plan, p_until: until, p_source: 'owner', p_event: null, p_customer: null });
      return json(200, { me: await meOf(Object.assign({}, who, { plan, until, given: plan !== 'free', cancelled: false })) });
    }
  };

  /**
   * A photo is asked for like anything else said in a chat, and stays in it.
   * photos.mjs decides whether there is one; this keeps under-18s out and
   * puts what came back into the conversation, so a reload still has it.
   */
  async function photo(request, ask) {
    const who = await adult(request.clone());
    const res = await ask(request);
    if (res.status !== 200) return res;
    const sent = await res.clone().json();
    if (typeof sent.companion === 'string' && UID.test(sent.companion)) {
      const { left, ...kept } = sent;
      await db.rpc('say', { p_person: who.id, p_companion: sent.companion, p_messages: [{ who: 'them', kind: 'photo', body: String(sent.caption || 'A photo').slice(0, 300), meta: kept }] });
    }
    return res;
  }

  /** Answer one request. Never throws. */
  return async function handle(request) {
    const url = new URL(request.url);
    // Supabase puts the function's name in front, Vercel's rewrite takes /api off.
    const path = url.pathname.replace(/^\/(?:functions\/v1\/)?api(?=\/|$)/, '').replace(/\/+$/, '') || '/health';
    const key = request.method + ' ' + path;
    try {
      const own = Object.hasOwn(routes, key) ? routes[key] : (Object.hasOwn(more, key) ? more[key] : null);
      if (!own) return json(404, { error: 'path' });
      const closed = COMPANY.includes(key) && refuseHere(request, now().getTime());
      if (closed) return closed;
      return key === 'POST /photo' ? await photo(request, own) : await own(request);
    } catch (err) {
      if (err instanceof Stop) return json(err.answer[0], err.answer[1]);
      log('[' + key + '] ' + (err && err.message));
      return json(503, { error: 'failed' });
    }
  };
}
