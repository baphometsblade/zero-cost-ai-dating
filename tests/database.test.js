/* ==========================================================================
   Zero Cost AI Dating — the server's database

   One set of checks run over two databases: the in-memory one every other test
   leans on, always, and the real SQL in supabase/migrations whenever ZC_PG
   names a Postgres that has it loaded:

     ZC_PG="-h /tmp/pg -p 5499 -U postgres -d zc" npm test

   So the stand-in cannot quietly come to behave better than the thing it
   stands in for, and what is checked here is what is deployed.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const hex = function () { return randomBytes(32).toString('hex'); };
const code = function () { return randomBytes(4).toString('hex').toUpperCase(); };
const DAY = 86400000;

function literal(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') return "'" + JSON.stringify(value).replace(/'/g, "''") + "'::jsonb";
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/** The real one, through psql, because this repo has no driver and wants none. */
function postgres(args) {
  const run = function (sql) {
    return new Promise(function (resolve, reject) {
      execFile('psql', args.concat(['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql]), { maxBuffer: 1e8 }, function (err, out, wrong) {
        if (err) reject(new Error('db: ' + wrong)); else resolve(out.trim());
      });
    });
  };
  return {
    run: run,
    rpc: async function (name, given) {
      const list = Object.keys(given || {}).map(function (k) { return k + ' => ' + literal(given[k]); });
      const out = await run('select to_jsonb(public.' + name + '(' + list.join(', ') + '))');
      return out === '' ? null : JSON.parse(out);
    }
  };
}

async function newcomer(db, by) {
  const token = hex();
  const invite = code();
  const id = await db.rpc('start_person', { p_token_hash: token, p_invite_code: invite, p_invited_by_code: by || null });
  return { id: id, token: token, invite: invite, who: function () { return db.rpc('who_is', { p_token_hash: token }); } };
}

function checks(label, open) {
  const on = function (name, fn) { test(label + ': ' + name, async function () { await fn(await open()); }); };
  const spend = function (db, id, more) {
    return db.rpc('spend', Object.assign({ p_person: id, p_kind: 'chat', p_units: 1, p_cost: 0, p_person_cap: null, p_site_cap: null, p_per: 'day' }, more));
  };

  on('a visitor is found by their token and by nothing else, and starts on Free', async function (db) {
    const p = await newcomer(db);
    const who = await p.who();
    assert.equal(who.id, p.id);
    assert.equal(who.plan, 'free');
    assert.equal(who.account, false);
    assert.equal(who.paying, false);
    assert.equal(await db.rpc('who_is', { p_token_hash: hex() }), null);
  });

  on('an address is counted by the day and stopped past its cap', async function (db) {
    const a = hex();
    const got = [];
    for (let i = 0; i < 4; i += 1) got.push(await db.rpc('address_ok', { p_address: a, p_what: 'start', p_cap: 3 }));
    assert.deepEqual(got, [true, true, true, false]);
    assert.equal(await db.rpc('address_ok', { p_address: a, p_what: 'other', p_cap: 3 }), true);
  });

  on('an address past its own cap uses up nothing that is shared, however many of its requests come at once', async function (db) {
    const near = hex(); const greedy = hex(); const other = hex();
    const act = function (visitor, cap, through) { return db.rpc('share_ok', { p_visitor: visitor, p_near: through, p_what: 'start', p_cap: cap, p_near_cap: 10 }); };
    const crowd = async function (visitor) {
      return (await Promise.all(Array.from({ length: 20 }, function () { return act(visitor, 5, near); }))).filter(Boolean).length;
    };
    assert.equal(await crowd(greedy), 5);
    assert.equal(await crowd(greedy), 0);
    assert.equal(await crowd(other), 5, 'twenty-five that were refused are not in the shared ten');
    const late = hex();
    assert.equal(await act(late, 5, near), false, 'the shared ten are gone');
    assert.equal(await act(late, 1, hex()), true, 'and an address that came too late for them was not written down');
    const alone = hex();
    assert.deepEqual([await act(alone, 1, null), await act(alone, 1, null)], [true, false], 'somebody with nothing in front of them has only their own');
  });

  on('requests arriving together cannot take more than the cap between them', async function (db) {
    const p = await newcomer(db);
    const all = await Promise.all(Array.from({ length: 12 }, function () { return spend(db, p.id, { p_person_cap: 5 }); }));
    assert.equal(all.filter(function (r) { return r.ok; }).length, 5);
    assert.ok(all.filter(function (r) { return !r.ok; }).every(function (r) { return r.why === 'person' && r.left === 0; }));
    assert.equal(await db.rpc('used_today', { p_person: p.id, p_kind: 'chat' }), 5);
  });

  on('the whole site stops at its own cap, which is in cost and shared', async function (db) {
    const kind = 'k' + randomBytes(4).toString('hex').replace(/\d/g, 'x');
    const a = await newcomer(db);
    const b = await newcomer(db);
    assert.equal((await spend(db, a.id, { p_kind: kind, p_cost: 6, p_site_cap: 10 })).ok, true);
    const no = await spend(db, b.id, { p_kind: kind, p_cost: 6, p_site_cap: 10 });
    assert.equal(no.ok, false);
    assert.equal(no.why, 'site');
    assert.equal(await db.rpc('used_today', { p_person: b.id, p_kind: kind }), 0);
    assert.equal((await spend(db, b.id, { p_kind: kind, p_cost: 4, p_site_cap: 10 })).ok, true);
  });

  on('a use is given back once, and the site can still be charged for it', async function (db) {
    const kind = 'k' + randomBytes(4).toString('hex').replace(/\d/g, 'y');
    const p = await newcomer(db);
    const one = await spend(db, p.id, { p_kind: kind, p_cost: 7, p_person_cap: 2, p_site_cap: 10 });
    assert.equal(await db.rpc('refund', { p_entry: one.entryId, p_keep_cost: true }), true);
    assert.equal(await db.rpc('refund', { p_entry: one.entryId, p_keep_cost: true }), false);
    assert.equal(await db.rpc('used_today', { p_person: p.id, p_kind: kind }), 0);
    assert.equal((await spend(db, p.id, { p_kind: kind, p_cost: 7, p_site_cap: 10 })).why, 'site');
    const two = await spend(db, p.id, { p_kind: kind, p_cost: 3, p_site_cap: 10 });
    assert.equal(await db.rpc('refund', { p_entry: two.entryId, p_keep_cost: false }), true);
    assert.equal((await spend(db, p.id, { p_kind: kind, p_cost: 3, p_site_cap: 10 })).ok, true);
  });

  on('a guessed cost is put right, for the person and for the site', async function (db) {
    const kind = 'k' + randomBytes(4).toString('hex').replace(/\d/g, 'z');
    const p = await newcomer(db);
    const one = await spend(db, p.id, { p_kind: kind, p_cost: 9, p_site_cap: 10 });
    assert.equal(await db.rpc('settle', { p_entry: one.entryId, p_cost: 2.5 }), true);
    assert.equal(Number((await db.rpc('cost_totals', { p_person: p.id }))[kind].cost), 2.5);
    assert.equal((await spend(db, p.id, { p_kind: kind, p_cost: 7.5, p_site_cap: 10 })).ok, true);
    await assert.rejects(db.rpc('settle', { p_entry: one.entryId, p_cost: -1 }));
    await assert.rejects(spend(db, p.id, { p_units: 0 }));
    await assert.rejects(spend(db, p.id, { p_cost: -5 }));
  });

  on('a plan lasts until its date, and one payment event moves it once', async function (db) {
    const p = await newcomer(db);
    const until = new Date(Date.now() + 30 * DAY).toISOString();
    const event = 'evt_' + hex();
    const set = { p_person: p.id, p_plan: 'plus', p_until: until, p_source: 'stripe', p_event: event, p_customer: 'cus_1' };
    assert.equal(await db.rpc('set_plan', set), true);
    assert.equal(await db.rpc('set_plan', Object.assign({}, set, { p_plan: 'action' })), false);
    const who = await p.who();
    assert.equal(who.plan, 'plus');
    assert.equal(who.paying, true);
    assert.equal(await db.rpc('customer_of', { p_person: p.id }), 'cus_1');
    // News of a renewal can be hours late, so the day after its date still counts.
    await db.rpc('set_plan', { p_person: p.id, p_plan: 'plus', p_until: new Date(Date.now() - DAY + 60000).toISOString(), p_source: 'stripe' });
    assert.equal((await p.who()).plan, 'plus');
    assert.equal((await db.rpc('cancel_plan', { p_person: p.id })).plan, 'plus');
    await db.rpc('set_plan', { p_person: p.id, p_plan: 'plus', p_until: new Date(Date.now() - DAY - 1000).toISOString(), p_source: 'stripe' });
    assert.equal((await p.who()).plan, 'free');
    assert.equal(await db.rpc('cancel_plan', { p_person: p.id }), null);
  });

  on('what the payment service says about renewing is what is kept', async function (db) {
    const p = await newcomer(db);
    const at = function (days) { return new Date(Date.now() + days * DAY).toISOString(); };
    const set = async function (more) {
      await db.rpc('set_plan', Object.assign({ p_person: p.id, p_plan: 'plus', p_until: at(30), p_source: 'stripe' }, more));
      const who = await p.who();
      return [who.plan, who.cancelled, who.owing];
    };
    assert.deepEqual(await set({ p_cancelled: false }), ['plus', false, false]);
    assert.deepEqual(await set({ p_cancelled: true }), ['plus', true, false], 'cancelled on the payment service\'s own page');
    assert.deepEqual(await set({ p_cancelled: true, p_until: at(60) }), ['plus', true, false]);
    assert.deepEqual(await set({ p_cancelled: false }), ['plus', false, false], 'and taken back there');
    assert.deepEqual(await set({ p_cancelled: false, p_owing: true }), ['plus', false, true]);
    assert.deepEqual(await set({ p_cancelled: false }), ['plus', false, false], 'paid after all');
    // A declined card is given its days once, and all of them again only after it has paid.
    const days = async function (n, owing) {
      await set({ p_until: at(n), p_owing: owing });
      return Math.round((new Date((await p.who()).until) - Date.now()) / DAY);
    };
    assert.deepEqual([await days(7, true), await days(20, true), await days(3, true), await days(30, false), await days(7, true)], [7, 7, 3, 30, 7]);
  });

  on('who asked to pay, and who can still be charged, are two things', async function (db) {
    const p = await newcomer(db);
    const is = async function () { const who = await p.who(); return [who.plan, who.paying, who.charging]; };
    assert.deepEqual(await is(), ['free', false, false]);
    assert.equal(await db.rpc('set_customer', { p_person: p.id, p_customer: 'cus_1' }), 'cus_1');
    assert.equal(await db.rpc('set_customer', { p_person: p.id, p_customer: 'cus_2' }), 'cus_1', 'made twice at once, the first stays');
    assert.deepEqual(await is(), ['free', true, false]);
    const set = function (more) { return db.rpc('set_plan', Object.assign({ p_person: p.id, p_plan: 'free', p_until: null, p_source: 'stripe' }, more)); };
    await set({ p_charging: true });
    assert.deepEqual(await is(), ['free', true, true], 'no plan any more, and a card still being tried');
    await set({});
    assert.deepEqual(await is(), ['free', true, true], 'nobody said');
    const tried = async function () { return (await db.rpc('still_charged')).includes(p.id); };
    assert.equal(await tried(), false);
    await db.rpc('set_age_stop', { p_person: p.id, p_stop: true, p_sure: false });
    assert.equal(await tried(), true, 'under 18, and still to be stopped');
    await db.rpc('set_age_stop', { p_person: p.id, p_stop: false });
    assert.equal(await tried(), false, 'it was a slip');
    await db.rpc('set_age_stop', { p_person: p.id, p_stop: true, p_sure: false });
    await set({ p_charging: false });
    assert.deepEqual(await is(), ['free', true, false]);
    assert.equal(await tried(), false);
    await db.rpc('delete_person', { p_person: p.id });
    assert.equal(await db.rpc('set_customer', { p_person: p.id, p_customer: 'cus_3' }), null);
  });

  on('a plan the owner gave outlives an older one that was paid for', async function (db) {
    const p = await newcomer(db);
    const set = async function (source, plan, days) {
      await db.rpc('set_plan', { p_person: p.id, p_plan: plan, p_until: days === null ? null : new Date(Date.now() + days * DAY).toISOString(), p_source: source });
      const who = await p.who();
      return [who.plan, who.until && Math.round((new Date(who.until) - Date.now()) / DAY), who.given].join(' ');
    };
    const steps = [
      ['stripe', 'plus', 3, 'plus 3 false'], ['owner', 'plus', 60, 'plus 60 true'], ['stripe', 'plus', 3, 'plus 60 true'], ['stripe', 'free', null, 'plus 60 true'],
      ['stripe', 'action', 30, 'action 30 false'], ['owner', 'action', 60, 'action 60 true'], ['stripe', 'plus', 90, 'action 60 true'], ['stripe', 'action', 90, 'action 90 false'],
      ['owner', 'plus', -2, 'free  false'], ['stripe', 'plus', 1, 'plus 1 false'], ['owner', 'plus', 60, 'plus 60 true'], ['owner', 'free', null, 'free  false']
    ];
    for (const [source, plan, days, now] of steps) assert.equal(await set(source, plan, days), now, source + ' ' + plan + ' ' + days);
  });

  on('cancelling keeps the plan to its end, and a repeat report does not undo it', async function (db) {
    const p = await newcomer(db);
    const until = new Date(Date.now() + 30 * DAY).toISOString();
    const set = { p_person: p.id, p_plan: 'plus', p_until: until, p_source: 'stripe' };
    assert.equal(await db.rpc('cancel_plan', { p_person: p.id }), null);
    await db.rpc('set_plan', set);
    assert.equal((await db.rpc('cancel_plan', { p_person: p.id })).plan, 'plus');
    await db.rpc('cancel_reason', { p_person: p.id, p_plan: 'plus', p_reason: ' Too dear ' });
    const { cancelReasons } = await db.rpc('export_person', { p_person: p.id });
    assert.deepEqual(cancelReasons.map(function (n) { return [n.plan, n.reason]; }), [['plus', 'Too dear']], 'kept once, and only when they said');
    await db.rpc('set_plan', set);
    let who = await p.who();
    assert.equal(who.plan, 'plus');
    assert.equal(who.cancelled, true);
    await db.rpc('set_plan', Object.assign({}, set, { p_until: new Date(Date.now() + 60 * DAY).toISOString() }));
    assert.equal((await p.who()).cancelled, false);
    await db.rpc('cancel_plan', { p_person: p.id });
    assert.equal((await db.rpc('resume_plan', { p_person: p.id })).plan, 'plus');
    who = await p.who();
    assert.equal(who.cancelled, false);
    await db.rpc('delete_person', { p_person: p.id });
    assert.equal(await db.rpc('set_plan', set), false, 'news about somebody who has gone is not an error');
  });

  on('an invitation thanks both sides, once, and ten friends is the most', async function (db) {
    const host = await newcomer(db);
    const friends = [];
    for (let i = 0; i < 12; i += 1) friends.push(await newcomer(db, host.invite));
    assert.equal((await host.who()).bonus, 0);
    assert.equal(await db.rpc('thank_inviter', { p_person: friends[0].id, p_units: 20, p_days: 7 }), true);
    assert.equal(await db.rpc('thank_inviter', { p_person: friends[0].id, p_units: 20, p_days: 7 }), false);
    assert.equal((await friends[0].who()).bonus, 20);
    assert.equal((await host.who()).bonus, 20);
    for (let i = 1; i < 12; i += 1) await db.rpc('thank_inviter', { p_person: friends[i].id, p_units: 20, p_days: 7 });
    const days = (new Date((await host.who()).bonusUntil) - Date.now()) / DAY;
    assert.ok(days > 69 && days < 71, 'ten friends at seven days each, not ' + days);
    assert.equal(await db.rpc('thank_inviter', { p_person: host.id, p_units: 20, p_days: 7 }), false);

    // Nor do more come of it when they all speak at once, or delete everything after.
    const busy = await newcomer(db);
    const crowd = await Promise.all(Array.from({ length: 14 }, function () { return newcomer(db, busy.invite); }));
    await Promise.all(crowd.map(function (f) { return db.rpc('thank_inviter', { p_person: f.id, p_units: 20, p_days: 7 }); }));
    for (const f of crowd.slice(0, 6)) await db.rpc('delete_person', { p_person: f.id });
    for (let i = 0; i < 3; i += 1) await db.rpc('thank_inviter', { p_person: (await newcomer(db, busy.invite)).id, p_units: 20, p_days: 7 });
    const most = (new Date((await busy.who()).bonusUntil) - Date.now()) / DAY;
    assert.ok(most > 69 && most < 71, 'still ten, not ' + most);
  });

  on('messages come back in order, a page at a time, and reading clears the count', async function (db) {
    const p = await newcomer(db);
    const them = function (n) { return { who: 'them', kind: 'chat', body: 'line ' + n, meta: null }; };
    await db.rpc('say', { p_person: p.id, p_companion: 'rin-matsuda', p_messages: [them(1), them(2)] });
    let chats = await db.rpc('chats_view', { p_person: p.id });
    assert.equal(chats[0].unread, 2);
    assert.equal(chats[0].last, 'line 2');
    const view = await db.rpc('thread_view', { p_person: p.id, p_companion: 'rin-matsuda' });
    assert.deepEqual(view.messages.map(function (m) { return m.body; }), ['line 1', 'line 2']);
    assert.equal((await db.rpc('chats_view', { p_person: p.id }))[0].unread, 0);
    const saved = await db.rpc('say', { p_person: p.id, p_companion: 'rin-matsuda', p_messages: [{ who: 'you', body: "it's mine", meta: null }, Object.assign(them(3), { meta: { mode: 'ai' } })] });
    assert.deepEqual(saved.map(function (m) { return m.who + ':' + m.body; }), ['you:it\'s mine', 'them:line 3']);
    assert.deepEqual(saved[1].meta, { mode: 'ai' });
    chats = await db.rpc('chats_view', { p_person: p.id });
    assert.equal(chats[0].unread, 0);
    assert.equal(chats[0].turns, 1);
    const older = await db.rpc('thread_view', { p_person: p.id, p_companion: 'rin-matsuda', p_before: saved[0].id, p_limit: 1 });
    assert.deepEqual(older.messages.map(function (m) { return m.body; }), ['line 2']);
    await assert.rejects(db.rpc('say', { p_person: p.id, p_companion: 'rin-matsuda', p_messages: [{ who: 'someone', body: 'x' }] }));
  });

  on('a message sent twice is saved once, and what was answered to it can be asked for', async function (db) {
    const p = await newcomer(db); const other = await newcomer(db);
    const say = function (who, sent, reply) {
      return db.rpc('say', { p_person: who.id, p_companion: 'a-b', p_messages: [{ who: 'them', kind: 'note', body: 'an AI' }, { who: 'you', body: 'hi', meta: { sent: sent } }, { who: 'them', body: reply }] });
    };
    const before = function (who, sent) { return db.rpc('said_before', { p_person: who.id, p_companion: 'a-b', p_sent: sent }); };
    assert.deepEqual(await before(p, 'abcd1234'), []);
    const got = await Promise.all(['one', 'two', 'three'].map(function (reply) { return say(p, 'abcd1234', reply); }));
    const saved = got.filter(Boolean);
    assert.equal(saved.length, 1);
    await db.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'them', kind: 'daily', body: 'later' }] });
    assert.deepEqual(await before(p, 'abcd1234'), saved[0].slice(1), 'the message and its own answer, and nothing said since');
    const view = await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' });
    assert.deepEqual([view.messages.length, view.turns], [4, 1]);
    assert.equal((await say(p, 'efgh5678', 'four')).length, 3);
    assert.equal((await say(other, 'abcd1234', 'five')).length, 3, 'two people may pick the same name');
    assert.equal((await db.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'you', body: 'hi' }, { who: 'you', body: 'hi' }] })).length, 2, 'and a message need not have one');
    await db.rpc('clear_thread', { p_person: p.id, p_companion: 'a-b' });
    assert.equal((await say(p, 'abcd1234', 'six')).length, 3);
  });

  on('a thread keeps its newest 600', async function (db) {
    const p = await newcomer(db);
    for (let i = 0; i < 7; i += 1) {
      await db.rpc('say', { p_person: p.id, p_companion: 'rin-matsuda', p_messages: Array.from({ length: 100 }, function (_, n) { return { who: 'them', body: String(i * 100 + n) }; }) });
    }
    const all = (await db.rpc('export_person', { p_person: p.id })).messages;
    assert.equal(all.length, 600);
    assert.equal(all[0].body, '100');
  });

  on('a fact replaces the last one about the same thing, and the oldest goes at the cap', async function (db) {
    const p = await newcomer(db);
    const keep = function (slot, fact) { return db.rpc('remember', { p_person: p.id, p_companion: 'a-b', p_slot: slot, p_fact: fact, p_cap: 3 }); };
    await keep('job', 'you are a nurse'); await keep('pet', 'you have a dog'); await keep('job', 'you are a pilot');
    let facts = (await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' })).memories;
    assert.deepEqual(facts.map(function (m) { return m.fact; }), ['you are a pilot', 'you have a dog']);
    assert.ok(facts.every(function (m) { return Math.abs(Date.now() - Date.parse(m.at)) < 600000; }), 'each with when it was last written');
    assert.ok(Date.parse(facts[0].at) >= Date.parse(facts[1].at));
    await keep('home', 'you live in Cork'); await keep('food', 'you like soup');
    facts = (await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' })).memories;
    assert.deepEqual(facts.map(function (m) { return m.slot; }), ['food', 'home', 'job']);
    // A plan that has ended keeps fewer. What is there stays, and a new one
    // takes the place of one old one, not of all that are over the number.
    const kept = async function () { return (await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' })).memories.map(function (m) { return m.slot; }); };
    const later = function (slot, cap) { return db.rpc('remember', { p_person: p.id, p_companion: 'a-b', p_slot: slot, p_fact: 'you said so', p_cap: cap }); };
    await later('home', 1);
    assert.deepEqual(await kept(), ['home', 'food', 'job']);
    await later('trip', 1);
    assert.deepEqual(await kept(), ['trip', 'home', 'food']);
    facts = (await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' })).memories;
    const other = await newcomer(db);
    assert.equal(await db.rpc('drop_memory', { p_person: other.id, p_id: facts[0].id }), false);
    assert.equal(await db.rpc('edit_memory', { p_person: other.id, p_id: facts[0].id, p_fact: 'not yours' }), null);
    assert.equal((await db.rpc('edit_memory', { p_person: p.id, p_id: facts[0].id, p_fact: 'you love soup' })).fact, 'you love soup');
    assert.equal(await db.rpc('drop_memory', { p_person: p.id, p_id: facts[0].id }), true);
  });

  on('a fact and its slot are held to the lengths the table allows, counted in characters', async function (db) {
    const p = await newcomer(db);
    const keep = function (slot, fact) { return db.rpc('remember', { p_person: p.id, p_companion: 'a-b', p_slot: slot, p_fact: fact, p_cap: 5 }); };
    // Two hundred guitars are four hundred places in a JavaScript string, and two hundred characters.
    const id = (await keep('s'.repeat(80), '\u{1F3B8}'.repeat(200))).id;
    await assert.rejects(keep('job', '\u{1F3B8}'.repeat(201)), /memories_fact_check/);
    await assert.rejects(keep('job', 'x'.repeat(201)), /memories_fact_check/);
    await assert.rejects(keep('job', '\u{1F3B8}\u{1F3B8}'), /memories_fact_check/);
    await assert.rejects(keep('s'.repeat(81), 'you said so'), /memories_slot_check/);
    await assert.rejects(keep('', 'you said so'), /memories_slot_check/);
    await assert.rejects(db.rpc('edit_memory', { p_person: p.id, p_id: id, p_fact: 'x'.repeat(201) }), /memories_fact_check/);
    await assert.rejects(db.rpc('edit_memory', { p_person: p.id, p_id: id, p_fact: '\u{1F3B8}\u{1F3B8}' }), /memories_fact_check/);
    assert.equal((await db.rpc('edit_memory', { p_person: p.id, p_id: id, p_fact: '\u{1F3B8}\u{1F3B8}\u{1F3B8}' })).fact, '\u{1F3B8}\u{1F3B8}\u{1F3B8}');
  });

  on('a daily message is claimed by one caller a day', async function (db) {
    const p = await newcomer(db);
    assert.equal(await db.rpc('claim_daily', { p_person: p.id, p_companion: 'a-b', p_day: '2026-12-22' }), false);
    await db.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'them', body: 'hi' }] });
    const got = await Promise.all([1, 2, 3].map(function () { return db.rpc('claim_daily', { p_person: p.id, p_companion: 'a-b', p_day: '2026-12-22' }); }));
    assert.equal(got.filter(Boolean).length, 1);
    assert.equal(await db.rpc('claim_daily', { p_person: p.id, p_companion: 'a-b', p_day: '2026-12-23' }), true);
  });

  on('a private code opens the same chats elsewhere, and a new one ends the old', async function (db) {
    const p = await newcomer(db);
    const first = hex(); const second = hex(); const device = hex();
    await db.rpc('set_backup', { p_person: p.id, p_token_hash: first });
    assert.equal(await db.rpc('who_is', { p_token_hash: first }), null, 'the code itself is not a way in');
    assert.equal((await p.who()).account, true);
    assert.equal(await db.rpc('use_backup', { p_backup_hash: first, p_token_hash: device }), p.id);
    assert.equal((await db.rpc('who_is', { p_token_hash: device })).id, p.id);
    await db.rpc('set_backup', { p_person: p.id, p_token_hash: second });
    assert.equal(await db.rpc('use_backup', { p_backup_hash: first, p_token_hash: hex() }), null);
    assert.equal(await db.rpc('use_backup', { p_backup_hash: p.token, p_token_hash: hex() }), null, 'a device token is not a code');
  });

  on('made companions stop at the cap and belong to who made them', async function (db) {
    const p = await newcomer(db); const other = await newcomer(db);
    const uid = function () { return 'made-' + randomBytes(6).toString('hex'); };
    const one = uid();
    assert.equal((await db.rpc('make_companion', { p_person: p.id, p_uid: one, p_spec: { name: 'Juno' }, p_cap: 1 })).uid, one);
    assert.equal(await db.rpc('make_companion', { p_person: p.id, p_uid: uid(), p_spec: { name: 'Two' }, p_cap: 1 }), null);
    assert.equal(await db.rpc('drop_companion', { p_person: other.id, p_uid: one }), false);
    await db.rpc('say', { p_person: p.id, p_companion: one, p_messages: [{ who: 'them', body: 'hi' }] });
    assert.equal(await db.rpc('drop_companion', { p_person: p.id, p_uid: one }), true);
    assert.deepEqual(await db.rpc('my_companions', { p_person: p.id }), []);
    assert.deepEqual(await db.rpc('chats_view', { p_person: p.id }), []);
  });

  on('a report copies the words, only from the reporter\'s own chat', async function (db) {
    const p = await newcomer(db); const other = await newcomer(db);
    const saved = await db.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'them', body: 'something off' }] });
    const report = function (who) { return db.rpc('file_report', { p_person: who.id, p_companion: 'a-b', p_message: saved[0].id, p_reason: 'hurtful', p_details: '' }); };
    assert.equal(await report(other), null);
    const id = await report(p);
    await db.rpc('clear_thread', { p_person: p.id, p_companion: 'a-b' });
    const open = (await db.rpc('owner_view', { p_days: 1 })).reports.find(function (r) { return r.id === id; });
    assert.equal(open.body, 'something off');
    assert.equal(await db.rpc('close_report', { p_id: id }), true);
    assert.equal(await db.rpc('close_report', { p_id: id }), false);
  });

  on('deleting somebody leaves nothing of theirs', async function (db) {
    const p = await newcomer(db);
    const email = 'x' + hex().slice(0, 12) + '@example.com';
    await db.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'you', body: 'secret' }] });
    await db.rpc('remember', { p_person: p.id, p_companion: 'a-b', p_slot: 'job', p_fact: 'you are a spy', p_cap: 5 });
    await db.rpc('join_waitlist', { p_email: email, p_plan: 'plus', p_person: p.id });
    await spend(db, p.id, {});
    const held = await db.rpc('export_person', { p_person: p.id });
    assert.equal(held.messages.length, 1);
    assert.equal(held.waitlist[0].email, email);
    const before = (await db.rpc('owner_view', { p_days: 1 })).waiting.plus;
    assert.equal(held.you.cameByInvitation, false);
    ['cancelReasons', 'steps', 'usage', 'plan', 'memories', 'companionsYouMade', 'reports'].forEach(function (k) { assert.ok(k in held, k); });
    await db.rpc('delete_person', { p_person: p.id });
    assert.equal(await p.who(), null);
    assert.equal((await db.rpc('thread_view', { p_person: p.id, p_companion: 'a-b' })).messages.length, 0);
    assert.equal((await db.rpc('owner_view', { p_days: 1 })).waiting.plus || 0, before - 1);
  });

  on('the download says which made companion is which, and lists every use there is', async function (db) {
    const p = await newcomer(db);
    const uid = 'made-' + randomBytes(6).toString('hex');
    await db.rpc('make_companion', { p_person: p.id, p_uid: uid, p_spec: { name: 'Rowan' }, p_cap: 1 });
    await spend(db, p.id, {});
    await db.rpc('refund', { p_entry: (await spend(db, p.id, { p_units: 2 })).entryId });
    const held = await db.rpc('export_person', { p_person: p.id });
    assert.deepEqual(held.companionsYouMade, [{ name: 'Rowan', uid: uid }]);
    assert.deepEqual(held.uses.map(function (u) { return [u.kind, u.units, Date.parse(u.at) > 0, u.givenBackAt !== null]; }), [['chat', 1, true, false], ['chat', 2, true, true]]);
  });

  on('a name is cut to forty characters and not through one', async function (db) {
    const p = await newcomer(db);
    await db.rpc('set_name', { p_person: p.id, p_name: 'a' + '\u{20BB7}'.repeat(45) });
    assert.equal((await p.who()).name, 'a' + '\u{20BB7}'.repeat(39));
  });

  on('joining the waiting list shows nobody that an address was there, and takes nothing over', async function (db) {
    const a = await newcomer(db); const b = await newcomer(db);
    const email = 'x' + hex().slice(0, 12) + '@example.com';
    const count = async function () { return (await db.rpc('owner_waitlist')).filter(function (w) { return w.email === email; }); };
    const join = function (more) { return db.rpc('join_waitlist', Object.assign({ p_email: email, p_plan: 'plus' }, more)); };
    await join({ p_person: a.id });
    await join({ p_person: b.id, p_plan: 'action' });
    assert.equal((await count()).length, 1, 'the owner sees an address once');
    await db.rpc('delete_person', { p_person: b.id });
    assert.equal((await count()).length, 1, 'somebody else typing it did not make it theirs to delete');
    await db.rpc('delete_person', { p_person: a.id });
    assert.equal((await count()).length, 0);

    // Joined before there was anybody to join as, and claimed by the same browser later.
    const key = hex();
    await join({ p_claim: key });
    await join({ p_claim: key, p_plan: 'action' });
    const c = await newcomer(db);
    await join({ p_person: c.id, p_claim: hex(), p_plan: 'plus' });
    await db.rpc('delete_person', { p_person: c.id });
    assert.equal((await count()).length, 1, 'the wrong key claims nothing');
    const d = await newcomer(db);
    await join({ p_person: d.id, p_claim: key, p_plan: 'action' });
    assert.deepEqual((await count()).map(function (w) { return w.plan; }), ['action']);
    await db.rpc('delete_person', { p_person: d.id });
    assert.equal((await count()).length, 0, 'and it goes with them');
  });

  on('a word that only hints at being under 18 can be put right every time', async function (db) {
    const p = await newcomer(db);
    const stop = function (sure) { return db.rpc('set_age_stop', { p_person: p.id, p_stop: true, p_sure: sure }); };
    const back = function () { return db.rpc('set_age_stop', { p_person: p.id, p_stop: false }); };
    for (let i = 0; i < 3; i += 1) {
      await stop(false);
      assert.deepEqual([(await p.who()).ageStop, (await p.who()).ageSure], [true, false]);
      assert.equal(await back(), true);
    }
    await stop(true);
    await stop(false);
    assert.equal((await p.who()).ageSure, true, 'a hint afterwards does not soften it');
    assert.equal(await back(), true);
    await stop(true);
    assert.equal(await back(), false);
    await stop(false);
    assert.equal(await back(), false);
  });

  on('saying you are under 18 can be taken back once', async function (db) {
    const p = await newcomer(db);
    await db.rpc('set_age_stop', { p_person: p.id, p_stop: true });
    assert.equal((await p.who()).ageStop, true);
    assert.equal(await db.rpc('set_age_stop', { p_person: p.id, p_stop: false }), true);
    await db.rpc('set_age_stop', { p_person: p.id, p_stop: true });
    assert.equal(await db.rpc('set_age_stop', { p_person: p.id, p_stop: false }), false);
    assert.equal((await p.who()).ageStop, true);
  });

  on('the totals count steps, people and plans', async function (db) {
    const p = await newcomer(db);
    const name = 'step_' + randomBytes(3).toString('hex');
    await db.rpc('note_event', { p_name: name, p_person: p.id });
    await db.rpc('note_event', { p_name: name, p_person: p.id });
    await db.rpc('note_event', { p_name: name });
    const seen = await db.rpc('owner_view', { p_days: 7 });
    assert.equal(seen.steps[name], 3);
    assert.equal(seen.stepPeople[name], 1);
    assert.ok(seen.people >= 1);
    assert.ok(seen.database > 1048576, 'and how much room the database takes');
    ['activeToday', 'newPeople', 'paying', 'cancelled', 'waiting', 'days', 'companions', 'reasons', 'reports', 'openReports'].forEach(function (k) { assert.ok(k in seen, k); });
  });

  on('the owner trying a plan is not somebody paying', async function (db) {
    const before = (await db.rpc('owner_view', { p_days: 1 })).paying.action || 0;
    const p = await newcomer(db);
    const set = function (source) { return db.rpc('set_plan', { p_person: p.id, p_plan: 'action', p_until: new Date(Date.now() + DAY).toISOString(), p_source: source }); };
    await set('owner');
    assert.equal((await db.rpc('owner_view', { p_days: 1 })).paying.action || 0, before);
    await set('stripe');
    assert.equal((await db.rpc('owner_view', { p_days: 1 })).paying.action, before + 1);
  });

  on('a report about a child or danger is shown before the rest', async function (db) {
    const p = await newcomer(db);
    const report = function (reason) { return db.rpc('file_report', { p_person: p.id, p_companion: 'a-b', p_message: null, p_reason: reason, p_details: '' }); };
    const first = await report('wrong'); const worst = await report('underage');
    const seen = await db.rpc('owner_view', { p_days: 1 });
    const at = function (id) { return seen.reports.findIndex(function (r) { return r.id === id; }); };
    assert.ok(at(worst) !== -1 && (at(first) === -1 || at(worst) < at(first)));
    assert.ok(seen.openReports >= 2);
    await db.rpc('close_report', { p_id: first }); await db.rpc('close_report', { p_id: worst });
  });
}

checks('in memory', async function () { return (await import('../server/dev/memory-db.mjs')).memoryDb(); });

const real = process.env.ZC_PG ? postgres(process.env.ZC_PG.split(' ')) : null;
if (real) {
  checks('in Postgres', async function () { return real; });

  test('in Postgres: the two roles a browser can use may read and run nothing', async function () {
    const out = await real.run("select count(*) from pg_proc p, unnest(array['anon','authenticated']) r where p.pronamespace = 'public'::regnamespace and has_function_privilege(r, p.oid, 'execute')");
    assert.equal(out, '0');
    const tables = await real.run("select count(*) from pg_class c, unnest(array['anon','authenticated']) r where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and (has_table_privilege(r, c.oid, 'select,insert,update,delete') or not c.relrowsecurity)");
    assert.equal(tables, '0');
  });

  test('in Postgres: the sweep takes only visitors who never spoke and will not be back', async function () {
    const all = [];
    for (let i = 0; i < 7; i += 1) all.push(await newcomer(real));
    await real.rpc('say', { p_person: all[1].id, p_companion: 'a-b', p_messages: [{ who: 'you', body: 'hi' }] });
    await real.rpc('set_backup', { p_person: all[2].id, p_token_hash: hex() });
    await real.rpc('make_companion', { p_person: all[3].id, p_uid: 'made-' + randomBytes(6).toString('hex'), p_spec: {}, p_cap: 1 });
    await real.rpc('join_waitlist', { p_email: 'x' + hex().slice(0, 12) + '@example.com', p_plan: 'plus', p_person: all[4].id });
    await real.rpc('file_report', { p_person: all[5].id, p_companion: 'a-b', p_message: null, p_reason: 'other', p_details: 'my name is on this' });
    const ids = all.slice(0, 6).map(function (p) { return "'" + p.id + "'"; }).join(',');
    await real.run("update public.people set seen_at = now() - interval '61 days' where id in (" + ids + "); delete from public.settings where key = 'swept_at'");
    assert.equal(await real.rpc('sweep'), true);
    assert.equal(await real.rpc('sweep'), false);
    const left = [];
    for (const p of all) left.push(Boolean(await p.who()));
    assert.deepEqual(left, [false, true, true, true, true, true, true]);
  });

  test('in Postgres: deleting somebody waits for what is being written about them, and is never refused for it', async function () {
    for (let i = 0; i < 25; i += 1) {
      const p = await newcomer(real); const friend = await newcomer(real, p.invite);
      const count = function () { return real.rpc('spend', { p_person: p.id, p_kind: 'chat', p_units: 1, p_cost: 0 }); };
      const uses = [await count(), await count()];
      const done = await Promise.allSettled([
        count(), count(), real.rpc('settle', { p_entry: uses[0].entryId, p_cost: 1 }), real.rpc('delete_person', { p_person: p.id }),
        real.rpc('refund', { p_entry: uses[1].entryId }), real.rpc('thank_inviter', { p_person: friend.id, p_units: 20, p_days: 7 }), count(), count()
      ]);
      assert.equal(done[3].status, 'fulfilled', String(done[3].reason));
      done.forEach(function (d) { assert.doesNotMatch(String(d.reason), /deadlock/); });
      assert.equal(await p.who(), null);
    }
  });

  test('in Postgres: a chat cleared or a person deleted while something is said leaves no words behind', async function () {
    const all = [];
    for (let i = 0; i < 25; i += 1) {
      const p = await newcomer(real); all.push(p);
      const say = function (body) { return real.rpc('say', { p_person: p.id, p_companion: 'a-b', p_messages: [{ who: 'you', body: body }] }); };
      await say('one');
      const last = i % 5 ? real.rpc.bind(null, 'clear_thread', { p_person: p.id, p_companion: 'a-b' }) : real.rpc.bind(null, 'delete_person', { p_person: p.id });
      const done = await Promise.allSettled([say('two'), last(), say('three')]);
      assert.equal(done[1].status, 'fulfilled', String(done[1].reason));
      done.forEach(function (d) { assert.doesNotMatch(String(d.reason), /deadlock/); });
    }
    const ids = all.map(function (p) { return "'" + p.id + "'"; }).join(',');
    assert.equal(await real.run('select count(*) from public.messages m where m.person_id in (' + ids + ') and not exists (select from public.threads t where t.person_id = m.person_id and t.companion = m.companion)'), '0');
  });

  test('in Postgres: the owner code works once', async function () {
    const p = await newcomer(real);
    const hash = hex();
    await real.run("insert into public.settings (key, value) values ('owner_code', jsonb_build_object('hash', '" + hash + "')) on conflict (key) do update set value = excluded.value");
    assert.equal(await real.rpc('claim_owner', { p_person: p.id, p_code_hash: hex() }), false);
    assert.equal(await real.rpc('claim_owner', { p_person: p.id, p_code_hash: hash }), true);
    assert.equal(await real.rpc('claim_owner', { p_person: p.id, p_code_hash: hash }), false);
    assert.equal((await p.who()).owner, true);
  });
}

test('every function the server calls is in the migration and in the stand-in', async function () {
  const sql = fs.readdirSync(path.join(__dirname, '..', 'supabase', 'migrations')).map(function (f) { return fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', f), 'utf8'); }).join('\n');
  const inSql = new Set(Array.from(sql.matchAll(/create (?:or replace )?function public\.(\w+)/g), function (m) { return m[1]; }));
  const memory = (await import('../server/dev/memory-db.mjs')).memoryDb();
  const called = new Set();
  ['app.mjs', 'base.mjs'].forEach(function (f) {
    for (const m of fs.readFileSync(path.join(__dirname, '..', 'server', f), 'utf8').matchAll(/rpc\('(\w+)'/g)) called.add(m[1]);
  });
  assert.ok(called.size > 25);
  for (const name of called) {
    assert.ok(inSql.has(name), name + ' is not in the migration');
    await memory.rpc(name, {}).catch(function (err) { assert.doesNotMatch(err.message, /no function/, name); });
  }
});
