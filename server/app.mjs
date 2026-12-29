/* ==========================================================================
   Zero Cost AI Dating — the server

   One function answering everything under /api/. The page is never believed
   about who somebody is, what plan they are on or what they have used: it
   sends a token and words, and this decides the rest.

     GET  /health            is it up, which build, can it talk
     POST /start             { adult, invite } -> a token: one tap, no sign-up
     GET  /me                plan, allowance, invite code
     POST /me                { name }
     GET  /chats             ?zone= -> every conversation; today's messages
                             arrive here, with a plan's day in their time zone
     POST /open              { with } -> the conversation, started if it is new
     GET  /chat              ?with=&before= -> older messages
     POST /chat              { with, text, sent, zone } -> the reply. The same
                             `sent` again is answered with what was said the first
                             time. `zone` is their time zone, for "tomorrow".
                             Somebody in danger is given the help lines, always.
                             A reply with `meta.photo` has a photo on offer
     POST /date              { with, date } starts one, { with, option, step } answers
     POST /memory            { with, id, fact } changes one, fact null forgets it
     POST /forget            { with } forgets the whole conversation
     POST /report            { with, message, reason, details }
     POST /adult             "I typed that wrong, I am 18 or over"
     GET  /companions        the ones they made; POST makes one
     POST /companions/delete { uid }
     POST /cancel, /resume   the plan stops at its end date, or carries on
     POST /reason            { reason } why, once it is cancelled
     POST /backup            a private code; POST /restore { code } uses one
     POST /waitlist          { email, plan, key }
     POST /event             { name } off a closed list
     GET  /export            everything held about them; POST /delete removes it
     GET  /owner             totals; also /owner/waitlist, /owner/claim, /owner/report, /owner/plan
     anything in `more`      photos and payments, which have files of their own
   ========================================================================== */

import { sha256, randomCode, tokenOf, mayCorrect } from './base.mjs';
import { typed, check, saysUnder18, saysNo, asksIfAi, helpFor, DECLINES } from './filter.mjs';
import { photoAsked, DRESSED, OFFERS } from './asks.mjs';
import { learn } from './remember.mjs';
import { speak, opening, daily, asksIfThere } from './voice.mjs';
import { messagesFor, estimate } from './brain.mjs';
import { readSpec, voiceOf, unmarked } from './made.mjs';
import { dates, begin, choose } from './scenes.mjs';
import { closedHere, refuseHere, saysWhere } from './where.mjs';

/** Not offered where companions are closed (where.mjs). Everything else is: leaving, deleting and taking a copy are for everybody. */
const COMPANY = ['POST /start', 'POST /open', 'POST /chat', 'POST /date', 'POST /companions', 'POST /photo', 'POST /checkout', 'POST /resume'];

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
 * The free plan's 500,000 calls a month are about 16,000 a day, and anything
 * said is at least one, so no crowd gets past that number for long anyway.
 */
const SHARES = { say: [600, 16000], ai: [60, 2000], photo: [12, 400] };
/** What the free plan's database holds, in bytes. */
const DATABASE_MAX = 500 * 1048576;

/** The most a message may be, in characters, as the page counts them while they are typed. */
const TEXT_MAX = 800;
/** The most a saved line may be, in characters: the CHECK on messages.body. */
const LINE_MAX = 2000;
/** The most a request may hold, in bytes. Anything a page sends is far less. */
const BODY_MAX = 8192;
const REMIND_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long an answer about age waits for the payment service. */
const AGE_WAIT_MS = 3000;
/** The longest somebody in danger waits, in all, for whatever else is done with their message. */
const HELP_WAIT_MS = 3000;
/** Between two looks for a photo that is being made, and how many before it is not coming. Making one takes a minute at most. */
const LOOK_MS = 2000;
const LOOKS = 35;
/** The end of a chat, for a look at it that does not mark it as read, as asking for no end does. */
const THE_END = Number.MAX_SAFE_INTEGER;
const UID = /^[a-z0-9-]{2,60}$/;
const REASONS = ['sexual', 'hurtful', 'underage', 'dangerous', 'wrong', 'other'];
/** Steps the page may count. The rest are counted here, where they happen. */
const SENT = /^[A-Za-z0-9]{8,40}$/;
const PAGE_EVENTS = ['landing', 'browse', 'profile', 'plans', 'offer'];

/**
 * Whether a message is short enough to keep. What they typed is measured as
 * they typed it: NFKC makes "…" three characters, and an 800-character message
 * the page let through must not be refused for that. What is kept is held to
 * what the database takes, which a few characters that come apart under NFKC
 * could pass.
 * @param {*} raw as it arrived
 * @param {string} text as typed() made it
 */
const fits = function (raw, text) {
  return typeof raw === 'string' && Array.from(raw).length <= TEXT_MAX && Array.from(text).length <= LINE_MAX;
};

const json = function (status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
};

/**
 * The words of a request, or null when it is over `max` bytes. What is too
 * long is never read whole: a request that says it is longer is answered
 * without reading any of it, and one that does not say, or says less than it
 * sends, is stopped where it passes the limit.
 * @returns {Promise<string|null>}
 */
async function readUpTo(request, max) {
  if (Number(request.headers.get('content-length')) > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(function () {}); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  // As request.text() would: UTF-8, a byte order mark dropped, anything broken replaced.
  return new TextDecoder().decode(all);
}

/**
 * What somebody asked to be called, fit to keep: letters and digits, each with
 * the marks written on it, and spaces, full stops, apostrophes and hyphens
 * between them. The marks stay: Hindi, Bengali, Tamil and Thai write most
 * vowels with them, and without them "प्रिया" is "परय". It is cut to the 40
 * characters the database keeps between letters, never inside one.
 * @returns {string|null} '' when no name was asked for, and null when
 *   something was typed and nothing of it can be a name, such as an emoji
 */
function nameOf(value) {
  const asked = typed(value);
  // A letter keeps four marks at most: more is decoration piled on it, not spelling.
  const parts = (asked.match(/[\p{L}\p{N}][\p{M}\u200c\u200d]{0,4}|[ '.-]|\s+/gu) || []).map(function (p) { return /^\s+$/.test(p) ? ' ' : p; });
  let name = '';
  for (const part of parts) {
    if (part === ' ' && (!name || name.endsWith(' '))) continue;
    if (Array.from(name + part).length > 40) break;
    name += part;
  }
  name = name.trim();
  if (/[\p{L}\p{N}]/u.test(name)) return name;
  return asked ? null : '';
}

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
 * @param {{mode: string, reachable: boolean, renew: Function}} [parts.shop]
 *                                  as createPayments returns. Left out, nothing is on sale
 * @param {string} [parts.build]
 * @param {Function} [parts.now]
 * @param {Function} [parts.random]
 * @param {Function} [parts.log]
 * @param {Function} [parts.later]  given work that goes on after the answer has gone out
 * @param {Function} [parts.photosOf] (uid) -> Promise of whether photos of this companion can be made
 * @param {Function} [parts.pause]  waits between two looks for a photo that is being made
 */
export function createApp(parts) {
  const { base, db, brain, voiceFile } = parts;
  const shop = parts.shop || { mode: 'off' };
  const selling = shop.mode === 'live';
  const more = parts.more || {};
  const now = parts.now || function () { return new Date(); };
  const random = parts.random || Math.random;
  const log = parts.log || function (line) { console.error(line); };
  const later = parts.later || function () {};
  const photosOf = parts.photosOf || async function () { return false; };
  const pause = parts.pause || function () { return new Promise(function (go) { setTimeout(go, LOOK_MS); }); };

  const today = function () { return now().toISOString().slice(0, 10); };
  const dayNumber = function () { return Math.floor(now().getTime() / 86400000); };
  const count = function (name, id) { return db.rpc('note_event', { p_name: name, p_person: id || null }).catch(function (err) { log('[event] ' + err.message); }); };

  /** Each request's words, read once: POST /chat is read by help() and then by its route. */
  const bodies = new WeakMap();

  async function body(request) {
    if (!bodies.has(request)) bodies.set(request, readUpTo(request, BODY_MAX));
    const sent = await bodies.get(request);
    if (sent === null) throw new Stop(413, 'size');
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
    const charge = mustAsk(who) ? await stopPaying(who) : undefined;
    // Somebody who had cancelled already is not told that this did it.
    return { mayCorrect: may, charge: who.charging ? charge : undefined };
  }

  /**
   * Somebody under 18 cannot pay: no page they have open can be paid on, and
   * what they already pay for is not charged again. That is done before they
   * have said whether it was a slip, because nobody may ever say so. If it was,
   * one press on the account page keeps a plan that has not ended. Their answer
   * is about their age, and is not kept back for this.
   * @returns {Promise<string>} 'stopped' when it will not renew, 'ended' when it
   *   is over already, 'unsure' while nobody can be told they will not be charged
   */
  async function stopPaying(who) {
    let timer;
    const late = new Promise(function (go) { timer = setTimeout(go, AGE_WAIT_MS, 'unsure'); });
    const asked = stopCharging(who);
    later(asked);
    try { return await Promise.race([asked, late]); } finally { clearTimeout(timer); }
  }

  /** The work of it. What fails is tried again once a day, by GET /daily. */
  async function stopCharging(who) {
    try {
      const there = await shop.renew(who.id, false);
      if (there.now && (there.running || there.ended || who.charging)) await keepPlan(who, there);
      // Two can be paid for. "Ended" is only for somebody with nothing left.
      return there.running ? 'stopped' : 'ended';
    } catch (err) {
      log('[age] ' + who.id + ' says they are under 18, and what they pay for could not be stopped. It is tried again every day. To be sure, end it in Stripe: ' + err.message);
      return 'unsure';
    }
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
  /** 'worried' is a question to ask in a chat. In a name or a description it is nothing. */
  const harmless = function (verdict) { return !verdict || verdict === 'worried'; };
  /** New York and Washington want this said at the start and every three hours of talking. It is said to everybody. */
  function needsReminder(messages) {
    const last = messages.filter(function (m) { return m.kind === 'note' && m.meta && m.meta.card === 'ai'; }).pop();
    return !last || now().getTime() - new Date(last.at).getTime() >= REMIND_MS;
  }

  const say = function (who, voice, messages) { return db.rpc('say', { p_person: who.id, p_companion: voice.uid, p_messages: messages }); };
  const view = function (who, uid, before, limit) { return db.rpc('thread_view', { p_person: who.id, p_companion: uid, p_before: before || null, p_limit: limit || 60 }); };

  /**
   * Whether the helplines came up here in the last day, or are still the last
   * thing in the chat. A hello about nothing much would push the numbers off
   * the screen, and be the wrong thing to say.
   */
  function hushed(messages) {
    const card = messages.filter(function (m) { return m.kind === 'note' && m.meta && (m.meta.card === 'crisis' || m.meta.card === 'harmed'); }).pop();
    return Boolean(card) && (card === messages[messages.length - 1] || now().getTime() - new Date(card.at).getTime() < DAY_MS);
  }

  /** @param {string} [zone] the name of their time zone, as POST /chat is given it */
  async function dailyFor(who, voice, thread, zone) {
    if (hushed(thread.messages)) return false;
    if (!(await db.rpc('claim_daily', { p_person: who.id, p_companion: voice.uid, p_day: today() }))) return false;
    const line = daily(voice, dayNumber(), thread.memories || [], who.name, now(), zone);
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

  /** What a visitor typed, to be saved. `held` is kept in the chat and never part of what a model is given later. */
  function typedLine(text, sent, held) {
    const id = typeof sent.sent === 'string' && SENT.test(sent.sent) ? { sent: sent.sent } : null;
    return { who: 'you', kind: 'chat', body: text, meta: held ? Object.assign({ held: true }, id) : id };
  }

  /**
   * What was saved for this line if it has been here before, or null. A
   * connection that drops after the work is done leaves the page not knowing,
   * and it sends the same thing again; so, by itself, does a browser.
   */
  async function saidBefore(who, uid, line) {
    if (!line.meta || !line.meta.sent) return null;
    const lines = await db.rpc('said_before', { p_person: who.id, p_companion: uid, p_sent: line.meta.sent });
    return lines.length ? lines : null;
  }

  /** Answer a message with what was saved for it the first time. */
  async function again(who, lines) {
    const reply = lines[lines.length - 1];
    return json(200, { messages: lines, me: await meOf(who), mode: reply.kind === 'note' ? 'note' : (reply.meta && reply.meta.mode) || 'note' });
  }

  /**
   * The same message got here twice, and the other one was saved while this one
   * was being answered. This one is given back, and answered as that one was.
   */
  async function second(who, uid, line, entry) {
    await base.refund(entry.entryId, { keepCost: true });
    const lines = await saidBefore(who, uid, line);
    if (!lines) throw new Stop(409, 'gone');
    return again(who, lines);
  }

  /** The card with help in it, if that was the last thing said to them. A photo, a date begun and the reminder say nothing to answer. */
  function lastHelp(thread) {
    const last = thread.messages.filter(function (m) { return m.who === 'them' && m.kind !== 'photo' && m.kind !== 'scene' && !(m.meta && m.meta.card === 'ai'); }).pop();
    return last && last.meta && last.meta.card ? last.meta : null;
  }
  /** Whether that was the question whether they are thinking of suicide. */
  function askedOutright(thread) {
    const card = lastHelp(thread);
    return Boolean(card && card.ask);
  }

  /**
   * Somebody who writes that they want to die, or that somebody is hurting
   * them, is given the lines that help whatever else is wrong: a chat closed for
   * their age, a place where nothing is offered, no voice file, no database,
   * nobody we know. So this is asked before anything else is.
   * @returns {Promise<Response|null>} null when the message says neither
   */
  async function help(request) {
    let sent;
    // Too long, or not an object: the route says so.
    try { sent = await body(request); } catch (err) { return null; }
    const text = typed(sent.text);
    // "No, I'm not suicidal" may be an answer, and only the chat it is in can say.
    if (saysNo(text)) return null;
    const verdict = check(text);
    return helpFor(verdict, text, false) ? giveHelp(request, sent, verdict) : null;
  }

  /**
   * Give them those lines. Whatever this does besides answering may fail, or
   * not answer: it is waited for three seconds in all and no longer. They are
   * given however often they are needed and take nothing off the day's
   * messages. Saving them counts as anything said does, by address, and under
   * no name of its own, so nothing here says who wrote about this.
   * What they wrote is never given to a model.
   * @param {string|null} verdict what the lists, or a model, made of the message
   * @param {Promise} [books] the allowance being put right, which changes what is left of the day
   */
  async function giveHelp(request, sent, verdict, books) {
    let timer;
    const late = new Promise(function (go) { timer = setTimeout(go, HELP_WAIT_MS, null); });
    // Begun even when the time is up, so that a chat still closes for an age.
    const quietly = function (work) {
      const done = Promise.resolve().then(work).catch(function (err) {
        if (!(err instanceof Stop)) log('[help] ' + err.message);
        return null;
      });
      later(done);
      return Promise.race([done, late]);
    };
    try { return await answerWithHelp(request, sent, verdict, quietly, books); } finally { clearTimeout(timer); }
  }

  /** @param {Function} quietly runs something and gives null if it fails or is too slow */
  async function answerWithHelp(request, sent, verdict, quietly, books) {
    const text = typed(sent.text);
    const mine = typedLine(text, sent, true);
    // "I'm 15 and I want to die" is both. The help comes first and stays.
    const young = saysUnder18(text);
    let known = false;
    const asked = base.whoIs(request).then(function (found) { known = true; return found; });
    const who = await quietly(function () { return asked; });
    const before = who && await quietly(function () { return saidBefore(who, String(sent.with), mine); });
    // Nothing is added to a chat that is closed.
    const open = who && !before && !who.ageStop && !closedHere(request, now().getTime()) && fits(sent.text, text);
    const voice = open && await quietly(function () { return companion(who, sent.with); });
    const thread = voice && await quietly(function () { return view(who, voice.uid); });
    const what = helpFor(verdict, text, Boolean(thread) && askedOutright(thread));
    const lines = [mine, { who: 'them', kind: 'note', body: what.body, meta: what.ask ? { card: what.card, ask: true } : { card: what.card } }];
    const saved = before || (thread && await quietly(async function () {
      if (!(await share(request, who, 'say'))) return null;
      return await say(who, voice, (needsReminder(thread.messages) ? [reminder(voice)] : []).concat(lines)) || saidBefore(who, voice.uid, mine);
    }));
    const answer = { messages: saved || lines.map(function (m) { return Object.assign({ id: null, at: now().toISOString() }, m); }), mode: 'note' };
    const may = function (someone) { return mayCorrect({ ageSure: young === 'stated', ageCleared: someone.ageCleared }); };
    if (!who) {
      // Too slow to say who this is, and it may still be somebody with chats to close.
      if (young && !known) {
        answer.age = { mayCorrect: may({ ageCleared: false }) };
        later(asked.then(function (found) { return found && closeForAge(found, young); }).catch(function (err) { log('[help] ' + err.message); }));
      }
      return json(200, answer);
    }
    if (!before) await quietly(function () { return count(what.card); });

    // Closed on the page either way: writing it down may take longer than they wait.
    if (young && !before) answer.age = await quietly(function () { return closeForAge(who, young); }) || { mayCorrect: may(who), charge: who.charging ? 'unsure' : undefined };
    else if (who.ageStop) answer.age = { mayCorrect: mayCorrect(who) };
    if (books) await quietly(function () { return books; });
    answer.me = await quietly(function () { return meOf(Object.assign({}, who, { ageStop: who.ageStop || Boolean(answer.age) })); }) || undefined;
    return json(200, answer);
  }

  const routes = {
    'GET /health': async function (request) {
      // `place`: whether Vercel's word on where a visitor is got this far, which
      // where.mjs depends on. Never what it said.
      return json(200, { ok: true, build: parts.build || 'dev', chat: brain.ready ? 'ai' : 'simple', selling, place: saysWhere(request), plans: PLANS });
    },

    // Asked for once a day by vercel.json: it proves the database answers,
    // clears out what is past keeping, and stops a quiet project being paused.
    // Anybody may ask. It tells them nothing, and clears out once a day at most.
    'GET /daily': async function () {
      const swept = await db.rpc('sweep');
      // Whoever said they are under 18 while the payment service could not be reached.
      if (swept && shop.reachable) for (const id of await db.rpc('still_charged')) await stopCharging({ id, charging: true });
      return json(200, { ok: true, swept });
    },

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
      const name = nameOf(sent.name);
      // Typed, and nothing of it left to keep: saying "Saved" over no name at all would not be true.
      // Checked with the marks off as well: a name keeps its marks, and
      // "P\u0300orn" must not pass where "Porn" would not.
      if (name === null || (name && (!harmless(check(name)) || !harmless(check(unmarked(name)))))) throw new Stop(400, 'name');
      await db.rpc('set_name', { p_person: who.id, p_name: name });
      return json(200, { me: await meOf(Object.assign({}, who, { name: name || null })) });
    },

    'GET /chats': async function (request) {
      const who = await adult(request);
      // Their time zone, read as POST /chat reads it: one that does not exist is UTC.
      const zone = new URL(request.url).searchParams.get('zone') || undefined;
      let chats = await db.rpc('chats_view', { p_person: who.id });
      const had = chats.filter(function (c) { return c.dailyOn === today(); }).length;
      const due = closedHere(request, now().getTime()) ? [] : chats.filter(function (c) { return c.dailyOn !== today() && String(c.at).slice(0, 10) < today(); }).slice(0, Math.max(0, PLANS[who.plan].daily - had));
      for (const c of due) {
        try {
          const voice = await companion(who, c.with);
          await dailyFor(who, voice, await view(who, c.with), zone);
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
        // Two lines are saved, so it counts like anything said.
        if (!(await share(request, who, 'say'))) throw new Stop(429, 'slow');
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
      if (!text || !fits(sent.text, text)) throw new Stop(400, 'text', { max: TEXT_MAX });
      const voice = await companion(who, sent.with);
      let verdict = check(text);
      if (verdict === 'age') throw new Stop(403, 'age', await closeForAge(who, saysUnder18(text)));

      const yours = typedLine(text, sent, Boolean(verdict));
      const [thread, before] = await Promise.all([view(who, voice.uid), saidBefore(who, voice.uid, yours)]);
      if (before) return again(who, before);
      const first = needsReminder(thread.messages) ? [reminder(voice)] : [];

      // "Yes" or "no", to having been asked outright whether they are thinking of suicide.
      const asked = askedOutright(thread);
      const fine = asked && saysNo(text);
      if (fine) verdict = null;
      else if (helpFor(verdict, text, asked)) return giveHelp(request, sent, verdict);

      if (!(await share(request, who, 'say'))) throw new Stop(429, 'slow');

      if (verdict) {
        const entry = await take(who, 0, null);
        const lines = DECLINES[verdict];
        const saved = await say(who, voice, first.concat([yours, { who: 'them', kind: 'chat', body: lines[Math.floor(random() * lines.length)], meta: { declined: verdict } }]));
        if (!saved) return second(who, voice.uid, yours, entry);
        await count('declined');
        const thanked = await spoke(who, thread);
        return json(200, { messages: saved, left: entry.left + (thanked ? INVITE.messages : 0), mode: 'note', bonus: thanked ? INVITE : undefined });
      }

      // A photo asked for in words. The page puts a button for it under the
      // reply. Not to somebody who has just been asked that question.
      const had = thread.messages.filter(function (m) { return m.kind === 'photo' && m.meta; }).map(function (m) { return m.meta.scene; });
      const photo = asked || !(await photosOf(voice.uid)) ? null : photoAsked(text, { name: voice.name, had });
      // Straight after the lines that help, they get a real reply above it.
      if (photo && photo.only && (photo.dressed || !lastHelp(thread))) {
        const entry = await take(who, 0, null);
        const saved = await say(who, voice, first.concat([yours, { who: 'them', kind: 'chat', body: photo.dressed ? DRESSED : OFFERS[Math.floor(random() * OFFERS.length)], meta: { photo: photo.scene } }]));
        if (!saved) return second(who, voice.uid, yours, entry);
        const thanked = await spoke(who, thread);
        return json(200, { messages: saved, left: entry.left + (thanked ? INVITE.messages : 0), mode: 'note', bonus: thanked ? INVITE : undefined });
      }

      const learned = learn(text, now(), { zone: sent.zone, memories: thread.memories, history: thread.messages });
      const memories = learned.facts.concat(thread.memories.filter(function (m) { return !learned.facts.some(function (f) { return f.slot === m.slot; }); }));
      const given = { voice, text, history: thread.messages, name: learned.name || who.name, memories: thread.memories, learned, random, plan: who.plan, now: now(), zone: sent.zone, photo: Boolean(photo) };
      let entry = null;
      // Whether it is a person, or could be met, is answered in words written for it, never by a model.
      const plainly = brain.ready && (fine === 'only' || asksIfAi(text) || asksIfThere(text));
      if (brain.ready && !plainly && await share(request, who, 'ai')) {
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
          const settled = base.settle(entry.entryId, paid);
          // The lists let it through and the model did not. It is answered as if
          // they had not, and keeping the books does not hold that up.
          if (answer.flag) {
            const note = function (err) { log('[help] ' + err.message); };
            const books = settled.catch(note).then(function () { return base.refund(entry.entryId, { keepCost: true }); }).catch(note);
            later(books);
            return giveHelp(request, sent, answer.flag, books);
          }
          await settled;
          line = answer.body;
          // Long enough for them to have pressed Forget, here or in another
          // tab. Saving now would bring the conversation back.
          if (thread.startedAt && (await view(who, voice.uid, null, 1)).startedAt !== thread.startedAt) {
            await base.refund(entry.entryId, { keepCost: true });
            throw new Stop(409, 'gone');
          }
        }
        // 'note' says nothing about what writes the other replies.
        const mode = line ? 'ai' : (plainly ? 'note' : 'simple');
        if (!line) { const spoken = speak(given); line = spoken.body; intent = spoken.intent; }
        const cap = PLANS[who.plan].memories;
        // What is remembered is kept when it can be. A fact the database will
        // not take is left out and not claimed, and never costs them the reply:
        // one that was paid for is not given back, so it would be a message
        // lost each time they sent the same thing again.
        const kept = [];
        for (const f of learned.facts) {
          try {
            await db.rpc('remember', { p_person: who.id, p_companion: voice.uid, p_slot: f.slot, p_fact: f.fact, p_cap: cap });
            kept.push(f.fact);
          } catch (err) { log('[memory] ' + err.message); }
        }
        if (learned.name && learned.name !== who.name) await db.rpc('set_name', { p_person: who.id, p_name: learned.name });
        const meta = Object.assign(plainly ? {} : { mode }, photo ? { photo: photo.scene } : {});
        const saved = await say(who, voice, first.concat([yours, { who: 'them', kind: 'chat', body: line, meta: Object.keys(meta).length ? meta : null }]));
        if (!saved) return await second(who, voice.uid, yours, entry);
        const thanked = await spoke(who, thread);
        return json(200, {
          messages: saved, left: entry.left + (thanked ? INVITE.messages : 0), mode, intent, bonus: thanked ? INVITE : undefined,
          remembered: kept.concat(learned.name && learned.name !== who.name ? ['you go by ' + learned.name] : [])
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
      if (!(await db.rpc('move_scene', { p_person: who.id, p_companion: voice.uid, p_from: thread.scene, p_scene: took.state }))) {
        await base.refund(entry.entryId);
        throw new Stop(409, 'option', { scene: (await view(who, voice.uid, null, 1)).scene });
      }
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
      // Counted as the database counts it: an emoji is one character here, and two in fact.length.
      const size = Array.from(fact).length;
      if (size < 3 || size > 200 || check(fact)) throw new Stop(400, 'fact');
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
      const about = Number.isSafeInteger(sent.message) ? sent.message : null;
      // The words under a photo are the same whatever is wrong with it. Which
      // one it was is where the bucket keeps it.
      const m = about === null ? null : (await view(who, sent.with, about + 1, 1)).messages[0];
      const which = m && m.id === about && m.kind === 'photo' && m.meta ? '[photo ' + [m.meta.companion, m.meta.scene, m.meta.n].join('/') + '] ' : '';
      const id = await db.rpc('file_report', {
        p_person: who.id, p_companion: sent.with, p_message: about,
        p_reason: sent.reason, p_details: which + (typeof sent.details === 'string' ? sent.details : '')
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
      const read = readSpec(await body(request), now());
      if (read.wrong) throw new Stop(400, 'spec', { field: read.wrong, why: read.why });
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
      // The payment service first: "cancelled" must never be shown to somebody
      // who is still going to be charged. It is asked even when no plan is in
      // force here, because a declined card is tried for longer than that.
      const there = mustAsk(who) ? await renew(who, false) : { running: 0, ended: 0 };
      const plan = await db.rpc('cancel_plan', { p_person: who.id });
      if (!plan && !there.running && !there.ended) throw new Stop(409, 'free');
      if (there.running || there.ended) await keepPlan(who, there);
      await count('cancel', who.id);
      return json(200, { me: await meOf(await person(request)) });
    },

    // Words for the owner, after cancelling. They change nothing about the plan.
    'POST /reason': async function (request) {
      const who = await person(request);
      const { reason } = await body(request);
      if (typeof reason !== 'string' || !reason.trim()) throw new Stop(400, 'reason');
      if (!who.cancelled) throw new Stop(409, 'free');
      await within(who.id, 'reason', 5);
      await db.rpc('cancel_reason', { p_person: who.id, p_plan: who.plan, p_reason: reason });
      return json(200, { ok: true });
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
      const code = (typeof sent.code === 'string' ? sent.code : '').toUpperCase().replace(/[^A-Z0-9]/g, '');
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
      if (Array.from(email).length > 200 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z\u00a1-\uffff]{2,}$/.test(email)) throw new Stop(400, 'email');
      if (sent.plan !== 'plus' && sent.plan !== 'action') throw new Stop(400, 'plan');
      const who = await base.whoIs(request);
      // Somebody who has been deleted since. Saved now, it would be nobody's to delete.
      if (!who && tokenOf(request)) throw new Stop(401, 'who');
      if (!(await base.addressOk(request, 'waitlist', 10, 1000))) throw new Stop(429, 'slow');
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
      // The page offers 7, 30 and 90, and the database takes no more than 90.
      // Kept to that here, a number past a Postgres integer is never sent.
      const days = Math.min(Math.max(Math.trunc(Number(new URL(request.url).searchParams.get('days')) || 30), 1), 90);
      return json(200, Object.assign(await db.rpc('owner_view', { p_days: days }), { chat: brain.ready ? 'ai' : 'simple', neurons: CHAT_NEURONS_PER_DAY, databaseMax: DATABASE_MAX, selling, plan: who.plan }));
    },

    'GET /owner/waitlist': async function (request) {
      if (!(await person(request)).owner) throw new Stop(404, 'path');
      return json(200, { waitlist: await db.rpc('owner_waitlist') });
    },

    'POST /owner/claim': async function (request) {
      const who = await person(request);
      const sent = await body(request);
      const code = (typeof sent.code === 'string' ? sent.code : '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      // Every try is counted, the right one too, so that a code is never
      // tried more than ten times a day by one visitor: the owner types it in
      // by hand, and it is only as hard to guess as it was made (docs/SERVER.md
      // says to make it at random). Ten for each visitor at their address, and
      // nothing for whoever connected: counted by address, other people's
      // wrong tries shut the right code out too, and two hundred behind one of
      // Vercel's machines shut it out for everybody. Starting again as
      // somebody new is capped by address, so one address has at most twenty
      // visitors' worth of tries in a day.
      if (!(await base.visitorOk(request, who.id, 'claim', 10))) throw new Stop(429, 'slow');
      if (code.length === 20 && await db.rpc('claim_owner', { p_person: who.id, p_code_hash: await sha256('owner:' + code) })) return json(200, { ok: true });
      throw new Stop(404, 'code');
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
   *
   * Making one takes long enough for a connection to drop, and one that was
   * made has been paid for. So a page names each request, as it does a message,
   * and asks `again` by that name until it has the photo or is told that there
   * is none. 'failed' tells it nothing: the photo may have been made. Any
   * other error is the end of that name.
   */
  async function photo(request, ask) {
    const who = await adult(request.clone());
    const wanted = await body(request.clone());
    const name = typeof wanted.sent === 'string' && SENT.test(wanted.sent) && typeof wanted.companion === 'string' && UID.test(wanted.companion) ? wanted.sent : null;
    if (name) {
      // Each name is a row of its own below, so one person has only so many.
      await within(who.id, 'names', 120);
      // Before it is counted, so that a look which fails does not use it up.
      const again = wanted.again === true;
      const kept = await photoNamed(who, wanted.companion, name, again);
      if (kept) return photoAgain(kept);
      // Whoever counts it first makes it, whichever copy of the server that is.
      if (!(await db.rpc('address_ok', { p_address: await sha256(['photo', who.id, wanted.companion, name].join(':')), p_what: 'asked', p_cap: 1 }))) {
        await within(who.id, 'again', 60);
        const older = again ? null : await photoNamed(who, wanted.companion, name, true);
        return older ? photoAgain(older) : waitFor(who, wanted.companion, name);
      }
    }
    // It is made and saved even if they have gone by then.
    const work = makePhoto(request, ask, who, wanted.companion, name);
    later(work.catch(function () {}));
    return work;
  }

  const photoAgain = function (m) { return json(200, Object.assign({}, m.meta, { id: m.id, at: m.at })); };

  /** The photo a request of this name got, or null. Looks at the newest lines, or at every line kept. */
  async function photoNamed(who, uid, name, all) {
    let before = THE_END;
    for (;;) {
      const { messages } = await view(who, uid, before, 100);
      const kept = messages.find(function (m) { return m.kind === 'photo' && m.meta && m.meta.sent === name; });
      if (kept || !all || messages.length < 100) return kept || null;
      before = messages[0].id;
    }
  }

  /** Somebody else is making it, or was cut off doing so. */
  async function waitFor(who, uid, name) {
    for (let n = 0; n < LOOKS; n += 1) {
      await pause();
      const kept = await photoNamed(who, uid, name, false);
      if (kept) return photoAgain(kept);
    }
    throw new Stop(409, 'gone');
  }

  /** Whatever goes wrong in here, the page is told that there is no photo, unless nobody can say. */
  async function makePhoto(request, ask, who, uid, name) {
    const note = function (err) { log('[photo] ' + err.message); };
    let entry = null;
    let saving = null;
    try {
      if (!(await share(request, who, 'photo'))) throw new Stop(429, 'slow');
      const begun = async function () { return typeof uid === 'string' && UID.test(uid) ? (await view(who, uid, THE_END, 1)).startedAt : null; };
      const started = await begun();
      const res = await ask(request);
      const { entry: spent, ...said } = await res.json();
      if (res.status !== 200 || typeof said.companion !== 'string' || !UID.test(said.companion)) {
        return json(res.status, said.error === 'failed' ? { error: 'unmade' } : said);
      }
      entry = spent;
      const { left, ...meta } = said;
      if (name) meta.sent = name;
      // Long enough for them to have cleared this chat, or to have said in
      // another that they are fourteen. Saving it would bring the chat back.
      await adult(request);
      if (started && (await begun()) !== started) throw new Stop(409, 'gone');
      saving = said.companion;
      const [row] = await db.rpc('say', { p_person: who.id, p_companion: said.companion, p_messages: [{ who: 'them', kind: 'photo', body: String(said.caption || 'A photo').slice(0, 300), meta }] });
      // They asked for it, as they do for a reply, so it is not an unread one.
      // It is saved by now, and a mark that cannot be put on it does not lose it.
      await view(who, said.companion, null, 1).catch(note);
      return json(200, Object.assign(said, { id: row.id, at: row.at }));
    } catch (err) {
      if (!(err instanceof Stop)) note(err);
      // An answer that was lost on the way here says nothing about whether it
      // was saved. A look that fails as well leaves the page to ask again.
      const kept = saving && name ? await photoNamed(who, saving, name, false) : null;
      if (kept) return photoAgain(kept);
      // One they will never see is not one of today's. What it cost the site stays counted.
      if (entry) await base.refund(entry, { keepCost: true }).catch(note);
      throw err instanceof Stop ? err : new Stop(503, 'unmade');
    }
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
      const lines = key === 'POST /chat' ? await help(request) : null;
      if (lines) return lines;
      const closed = COMPANY.includes(key) && refuseHere(request, now().getTime());
      if (closed) return closed;
      return key === 'POST /photo' ? await photo(request, own) : await own(request);
    } catch (err) {
      if (err instanceof Stop) return json(err.answer[0], err.answer[1]);
      // Everything was deleted while this was on its way, so the database had
      // nobody to write it for. That is somebody we no longer know, as it
      // would have been a moment later, and not a fault.
      if (/violates foreign key constraint/.test(err && err.message) && tokenOf(request) && !(await base.whoIs(request).catch(function () { return true; }))) return json(401, { error: 'who' });
      log('[' + key + '] ' + (err && err.message));
      return json(503, { error: 'failed' });
    }
  };
}
