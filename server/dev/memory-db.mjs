/* ==========================================================================
   Zero Cost AI Dating — the database, in memory

   The same functions as supabase/migrations, by the same names and with the
   same answers, kept in ordinary objects. The tests and the browser suite run
   against this, and so does `npm run dev`, so none of them needs a database or
   a key. tests/database.test.js holds it to the SQL: every check there runs
   here always, and against a real Postgres too when one is named in ZC_PG.

   Never deployed. Nothing outside server/dev and the tests imports it.
   ========================================================================== */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

/** @param {{now?: Function}} [options] */
export function memoryDb({ now = () => new Date() } = {}) {
  const t = {
    people: new Map(), sessions: new Map(), plans: new Map(), planEvents: new Set(), cancelNotes: [], ledger: [], usage: new Map(), site: new Map(),
    address: new Map(), threads: new Map(), messages: [], memories: [], made: [], reports: [], waitlist: [], events: new Map(), eventPeople: new Map(), settings: new Map(),
    // What the real one takes on disk. There is no disk here, so it is whatever a test says.
    bytes: 12 * 1048576
  };
  let nextId = 1;
  let tick = 0;
  const iso = () => now().toISOString();
  const today = () => iso().slice(0, 10);
  const later = (at) => Boolean(at) && new Date(at) > now();
  /** A plan lasts a day past its date. See in_force() in the migration. */
  const inForce = (l) => Boolean(l) && new Date(l.until).getTime() + 86400000 > now().getTime();
  const key = (...parts) => parts.join('|');
  const at = (map, k, start) => { if (!map.has(k)) map.set(k, start()); return map.get(k); };
  const copy = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const thread = (p, c) => t.threads.get(key(p, c));
  const threadMessages = (p, c) => t.messages.filter((m) => m.p === p && m.c === c);
  /** The message a page gave this name to. */
  const named = (p, c, sent) => threadMessages(p, c).find((m) => m.who === 'you' && m.meta && m.meta.sent === sent);
  const threadMemories = (p, c) => t.memories.filter((m) => m.p === p && m.c === c).sort((a, b) => b.n - a.n);
  const shown = (m) => ({ id: m.id, who: m.who, kind: m.kind, body: m.body, meta: m.meta, at: m.at });
  /** One line for each address: the plan it asked for last, and when it first asked. */
  const waiting = () => [...new Set(t.waitlist.map((w) => w.email))].map((email) => {
    const rows = t.waitlist.filter((w) => w.email === email);
    return { email, plan: rows.reduce((a, b) => (b.at > a.at || (b.at === a.at && b.n > a.n) ? b : a)).plan, at: rows.map((w) => w.at).sort()[0] };
  });
  const fail = (why) => { throw new Error('db: ' + why); };
  /** The CHECKs on memories in the tables' migration. char_length counts characters, as Array.from does. */
  const factFits = (slot, fact) => {
    const n = (s) => (typeof s === 'string' ? Array.from(s).length : 0);
    if (n(slot) < 1 || n(slot) > 80) fail('new row for relation "memories" violates check constraint "memories_slot_check"');
    if (n(fact) < 3 || n(fact) > 200) fail('new row for relation "memories" violates check constraint "memories_fact_check"');
  };

  const fn = {
    address_ok({ p_address, p_what, p_cap }) {
      const row = at(t.address, key(p_address, p_what, today()), () => ({ n: 0 }));
      row.n += 1;
      return row.n <= p_cap;
    },
    share_ok({ p_visitor, p_near, p_what, p_cap, p_near_cap }) {
      const used = (address) => (t.address.get(key(address, p_what, today())) || { n: 0 }).n;
      if (used(p_near) >= p_near_cap || used(p_visitor) >= p_cap) return false;
      fn.address_ok({ p_address: p_visitor, p_what, p_cap });
      return p_near === null || fn.address_ok({ p_address: p_near, p_what, p_cap: p_near_cap });
    },
    start_person({ p_token_hash, p_invite_code, p_invited_by_code = null }) {
      if ([...t.people.values()].some((p) => p.invite === p_invite_code)) fail('invite code taken');
      const from = p_invited_by_code === null ? null : [...t.people.values()].find((p) => p.invite === p_invited_by_code);
      const id = randomUUID();
      t.people.set(id, { id, at: iso(), seen: iso(), name: null, owner: false, invite: p_invite_code, by: from ? from.id : null, customer: null, charging: false, bonusUntil: null, bonus: 0, thanked: 0, ageStop: false, ageCleared: false, ageSure: true });
      t.sessions.set(p_token_hash, { p: id, kind: 'device', n: (tick += 1) });
      return id;
    },
    thank_inviter({ p_person, p_units, p_days }) {
      const p = t.people.get(p_person);
      if (!p || p.bonusUntil !== null || !p.by) return false;
      const add = (from) => new Date(Math.max(from ? new Date(from).getTime() : 0, now().getTime()) + p_days * 86400000).toISOString();
      p.bonus = p_units; p.bonusUntil = add(null);
      const from = t.people.get(p.by);
      if (from.thanked < 10) { from.thanked += 1; from.bonus = p_units; from.bonusUntil = add(from.bonusUntil); }
      return true;
    },
    who_is({ p_token_hash }) {
      const s = t.sessions.get(p_token_hash);
      if (!s || s.kind !== 'device') return null;
      const p = t.people.get(s.p);
      const l = t.plans.get(p.id);
      const on = inForce(l);
      const bonus = later(p.bonusUntil);
      p.seen = iso();
      return {
        id: p.id, name: p.name, ageStop: p.ageStop, ageCleared: p.ageCleared, ageSure: p.ageSure, owner: p.owner, invite: p.invite, invited: Boolean(p.by) && p.bonusUntil === null,
        plan: on ? l.plan : 'free', until: on ? l.until : null, cancelled: on && l.cancelledAt !== null, owing: on && l.owing, given: on && l.source === 'owner',
        bonus: bonus ? p.bonus : 0, bonusUntil: bonus ? p.bonusUntil : null, paying: p.customer !== null, charging: p.charging,
        account: [...t.sessions.values()].some((b) => b.p === p.id && b.kind === 'backup')
      };
    },
    spend({ p_person, p_kind, p_units, p_cost, p_person_cap = null, p_site_cap = null, p_per = 'day' }) {
      if (!(p_units >= 1)) fail('units must be at least 1');
      if (!(p_cost >= 0)) fail('cost cannot be negative');
      if (p_per !== 'day' && p_per !== 'month') fail('per must be day or month');
      // As Postgres words it when somebody is deleted while this is on its way.
      if (!t.people.has(p_person)) fail('insert or update on table "usage_days" violates foreign key constraint "usage_days_person_id_fkey"');
      const used = fn.used_today({ p_person, p_kind, p_per });
      const site = at(t.site, key(p_kind, today()), () => ({ units: 0, cost: 0 }));
      const left = (n) => (p_person_cap === null ? null : Math.max(p_person_cap - n, 0));
      if (p_person_cap !== null && used + p_units > p_person_cap) return { ok: false, why: 'person', used, left: left(used) };
      if (p_site_cap !== null && site.cost + p_cost > p_site_cap) return { ok: false, why: 'site', used, left: left(used) };
      const day = at(t.usage, key(p_person, p_kind, today()), () => ({ units: 0, cost: 0 }));
      site.units += p_units; site.cost += p_cost; day.units += p_units; day.cost += p_cost;
      const e = { id: nextId++, p: p_person, kind: p_kind, day: today(), units: p_units, cost: p_cost, at: iso(), refunded: null };
      t.ledger.push(e);
      return { ok: true, entryId: e.id, used: used + p_units, left: left(used + p_units) };
    },
    refund({ p_entry, p_keep_cost = false }) {
      const e = t.ledger.find((x) => x.id === p_entry && !x.refunded);
      if (!e) return false;
      e.refunded = iso();
      [t.site.get(key(e.kind, e.day)), t.usage.get(key(e.p, e.kind, e.day))].forEach((row) => {
        if (!row) return;
        row.units = Math.max(row.units - e.units, 0);
        if (!p_keep_cost) row.cost = Math.max(row.cost - e.cost, 0);
      });
      return true;
    },
    settle({ p_entry, p_cost }) {
      if (!(p_cost >= 0)) fail('cost cannot be negative');
      const e = t.ledger.find((x) => x.id === p_entry && !x.refunded);
      if (!e) return false;
      [t.site.get(key(e.kind, e.day)), t.usage.get(key(e.p, e.kind, e.day))].forEach((row) => { if (row) row.cost = Math.max(row.cost - e.cost + p_cost, 0); });
      e.cost = p_cost;
      return true;
    },
    used_today({ p_person, p_kind, p_per = 'day' }) {
      let n = 0;
      t.usage.forEach((row, k) => {
        const [p, kind, day] = k.split('|');
        if (p === p_person && kind === p_kind && (p_per === 'month' ? day.slice(0, 7) === today().slice(0, 7) : day === today())) n += row.units;
      });
      return n;
    },
    cost_totals({ p_person }) {
      const out = {};
      t.usage.forEach((row, k) => {
        const [p, kind] = k.split('|');
        if (p !== p_person) return;
        out[kind] = out[kind] || { units: 0, cost: 0 };
        out[kind].units += row.units; out[kind].cost += row.cost;
      });
      return out;
    },
    set_plan({ p_person, p_plan, p_until, p_source, p_event = null, p_customer = null, p_cancelled = null, p_owing = false, p_charging = null }) {
      const p = t.people.get(p_person);
      if (!p) return false;
      if (p_event !== null) {
        if (t.planEvents.has(p_event)) return false;
        t.planEvents.add(p_event);
      }
      if (p_customer !== null) p.customer = p_customer;
      if (p_charging !== null) p.charging = p_charging;
      const was = t.plans.get(p_person);
      const gift = was && was.source === 'owner' && p_source !== 'owner';
      if (p_plan === 'free' || p_until === null) { if (!gift) t.plans.delete(p_person); return true; }
      if (!['plus', 'action'].includes(p_plan)) fail('no such plan');
      let until = new Date(p_until).toISOString();
      const asGood = was && (p_plan === was.plan ? until >= was.until : p_plan === 'action');
      if (gift && inForce(was) && !asGood) return true;
      if (was && was.owing && p_owing && was.until < until) until = was.until;
      const before = was ? was.cancelledAt : null;
      const same = was && until <= was.until && was.plan === p_plan;
      const cancelledAt = p_cancelled ? before || iso() : (p_cancelled === null && same ? before : null);
      t.plans.set(p_person, { plan: p_plan, until, source: p_source, cancelledAt, owing: Boolean(p_owing) });
      return true;
    },
    customer_of({ p_person }) { const p = t.people.get(p_person); return p ? p.customer : null; },
    set_customer({ p_person, p_customer }) {
      const p = t.people.get(p_person);
      if (!p) return null;
      p.customer = p.customer || p_customer;
      return p.customer;
    },
    cancel_plan({ p_person }) {
      const l = t.plans.get(p_person);
      if (!inForce(l)) return null;
      l.cancelledAt = l.cancelledAt || iso();
      return { plan: l.plan, until: l.until, source: l.source };
    },
    cancel_reason({ p_person, p_plan, p_reason }) { t.cancelNotes.push({ p: p_person, plan: p_plan, reason: p_reason.trim().slice(0, 300), at: iso() }); return null; },
    resume_plan({ p_person }) {
      const l = t.plans.get(p_person);
      if (!inForce(l)) return null;
      l.cancelledAt = null;
      return { plan: l.plan, until: l.until, source: l.source };
    },
    say({ p_person, p_companion, p_messages }) {
      if (!t.people.has(p_person)) fail('insert or update on table "threads" violates foreign key constraint "threads_person_id_fkey"');
      if (p_messages.some((m) => m.who === 'you' && m.meta && m.meta.sent && named(p_person, p_companion, m.meta.sent))) return null;
      const batch = (tick += 1);
      const row = at(t.threads, key(p_person, p_companion), () => ({ p: p_person, c: p_companion, startedAt: iso(), lastAt: iso(), turns: 0, summary: '', dailyOn: null, readTo: 0, scene: null }));
      const saved = p_messages.map((m) => {
        if (!['you', 'them'].includes(m.who) || !m.body || Array.from(m.body).length > 2000) fail('bad message');
        const put = { id: nextId++, p: p_person, c: p_companion, who: m.who, kind: m.kind || 'chat', body: m.body, meta: copy(m.meta), at: iso(), batch };
        t.messages.push(put);
        return put;
      });
      row.lastAt = iso();
      row.turns += saved.filter((m) => m.who === 'you').length;
      if (row.turns && saved.some((m) => m.who === 'you')) row.readTo = saved[saved.length - 1].id;
      const extra = threadMessages(p_person, p_companion).slice(0, -600);
      if (extra.length) t.messages = t.messages.filter((m) => !extra.includes(m));
      return copy(saved.map(shown));
    },
    said_before({ p_person, p_companion, p_sent }) {
      const first = named(p_person, p_companion, p_sent);
      return copy(first ? threadMessages(p_person, p_companion).filter((m) => m.batch === first.batch && m.id >= first.id).map(shown) : []);
    },
    remember({ p_person, p_companion, p_slot, p_fact, p_cap }) {
      factFits(p_slot, p_fact);
      let row = t.memories.find((m) => m.p === p_person && m.c === p_companion && m.slot === p_slot);
      const fresh = !row;
      if (row) { row.fact = p_fact; row.n = (tick += 1); row.at = iso(); } else {
        row = { id: nextId++, p: p_person, c: p_companion, slot: p_slot, fact: p_fact, n: (tick += 1), at: iso() };
        t.memories.push(row);
      }
      const all = threadMemories(p_person, p_companion);
      if (fresh && all.length > Math.min(Math.max(p_cap, 1), 60)) t.memories = t.memories.filter((m) => m !== all[all.length - 1]);
      return { id: row.id, slot: row.slot, fact: row.fact };
    },
    claim_daily({ p_person, p_companion, p_day }) {
      const row = thread(p_person, p_companion);
      if (!row || (row.dailyOn !== null && row.dailyOn >= p_day)) return false;
      row.dailyOn = p_day;
      return true;
    },
    note_event({ p_name, p_person = null }) {
      const k = key(p_name, today());
      t.events.set(k, (t.events.get(k) || 0) + 1);
      if (p_person) at(t.eventPeople, key(p_name, p_person), () => today());
      return null;
    },
    set_backup({ p_person, p_token_hash }) {
      t.sessions.forEach((s, k) => { if (s.p === p_person && s.kind === 'backup') t.sessions.delete(k); });
      t.sessions.set(p_token_hash, { p: p_person, kind: 'backup', n: (tick += 1) });
      return null;
    },
    use_backup({ p_backup_hash, p_token_hash }) {
      const s = t.sessions.get(p_backup_hash);
      if (!s || s.kind !== 'backup') return null;
      t.sessions.set(p_token_hash, { p: s.p, kind: 'device', n: (tick += 1) });
      [...t.sessions].filter(([, x]) => x.p === s.p && x.kind === 'device').sort((a, b) => b[1].n - a[1].n).slice(10).forEach(([k]) => t.sessions.delete(k));
      return s.p;
    },
    thread_view({ p_person, p_companion, p_before = null, p_limit = 60 }) {
      const all = threadMessages(p_person, p_companion).filter((m) => p_before === null || m.id < p_before);
      const messages = all.slice(-Math.min(Math.max(p_limit, 1), 100));
      const row = thread(p_person, p_companion);
      if (row && p_before === null && messages.length) row.readTo = Math.max(row.readTo, messages[messages.length - 1].id);
      return copy({
        messages: messages.map(shown), memories: threadMemories(p_person, p_companion).map((m) => ({ id: m.id, slot: m.slot, fact: m.fact, at: m.at })),
        summary: row ? row.summary : '', scene: row ? row.scene : null, turns: row ? row.turns : 0,
        startedAt: row ? row.startedAt : null, lastAt: row ? row.lastAt : null, dailyOn: row ? row.dailyOn : null
      });
    },
    chats_view({ p_person }) {
      return copy([...t.threads.values()].filter((r) => r.p === p_person).sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1)).map((r) => {
        const all = threadMessages(p_person, r.c);
        const last = all[all.length - 1];
        return { with: r.c, at: r.lastAt, turns: r.turns, dailyOn: r.dailyOn, last: last ? last.body : null, lastWho: last ? last.who : null, unread: all.filter((m) => m.who === 'them' && m.id > r.readTo).length };
      }));
    },
    set_scene({ p_person, p_companion, p_scene }) { const r = thread(p_person, p_companion); if (r) r.scene = copy(p_scene); return null; },
    move_scene({ p_person, p_companion, p_from, p_scene }) {
      const r = thread(p_person, p_companion);
      if (!r || !r.scene || !isDeepStrictEqual(copy(r.scene), copy(p_from))) return false;
      r.scene = copy(p_scene);
      return true;
    },
    set_summary({ p_person, p_companion, p_summary }) { const r = thread(p_person, p_companion); if (r) r.summary = p_summary.slice(0, 1200); return null; },
    edit_memory({ p_person, p_id, p_fact }) {
      const m = t.memories.find((x) => x.id === p_id && x.p === p_person);
      if (!m) return null;
      factFits(m.slot, p_fact);
      m.fact = p_fact; m.n = (tick += 1); m.at = iso();
      return { id: m.id, slot: m.slot, fact: m.fact };
    },
    drop_memory({ p_person, p_id }) {
      const n = t.memories.length;
      t.memories = t.memories.filter((x) => !(x.id === p_id && x.p === p_person));
      return t.memories.length < n;
    },
    clear_thread({ p_person, p_companion }) {
      t.messages = t.messages.filter((m) => !(m.p === p_person && m.c === p_companion));
      t.memories = t.memories.filter((m) => !(m.p === p_person && m.c === p_companion));
      t.threads.delete(key(p_person, p_companion));
      return null;
    },
    set_name({ p_person, p_name }) { const p = t.people.get(p_person); if (p) p.name = Array.from(p_name).slice(0, 40).join('').trim() || null; return null; },
    set_age_stop({ p_person, p_stop, p_sure = true }) {
      const p = t.people.get(p_person);
      if (p_stop) { p.ageSure = p_sure || (p.ageStop && p.ageSure); p.ageStop = true; return true; }
      if (!p.ageStop || (p.ageSure && p.ageCleared)) return false;
      p.ageStop = false; p.ageCleared = p.ageCleared || p.ageSure;
      return true;
    },
    file_report({ p_person, p_companion, p_message = null, p_reason, p_details = '' }) {
      if (t.reports.filter((r) => r.p === p_person && now() - new Date(r.at) < 86400000).length >= 20) return null;
      let body = null;
      if (p_message !== null) {
        const m = threadMessages(p_person, p_companion).find((x) => x.id === p_message);
        if (!m) return null;
        body = m.body;
      }
      const r = { id: nextId++, p: p_person, companion: p_companion, body, reason: p_reason, details: String(p_details || '').trim().slice(0, 500) || null, status: 'open', at: iso() };
      t.reports.push(r);
      return r.id;
    },
    close_report({ p_id }) { const r = t.reports.find((x) => x.id === p_id && x.status === 'open'); if (!r) return false; r.status = 'done'; return true; },
    join_waitlist({ p_email, p_plan, p_person = null, p_claim = null }) {
      const email = p_email.trim().toLowerCase();
      const early = p_person && p_claim ? t.waitlist.find((w) => w.email === email && w.p === null && w.claim === p_claim) : null;
      if (early) t.waitlist = t.waitlist.filter((w) => w !== early);
      const claim = p_person ? null : p_claim;
      const was = t.waitlist.find((w) => w.email === email && w.p === p_person && w.claim === claim);
      if (was) was.plan = p_plan;
      else t.waitlist.push({ email, plan: p_plan, p: p_person, claim, at: early ? early.at : iso(), n: (tick += 1) });
      return null;
    },
    make_companion({ p_person, p_uid, p_spec, p_cap }) {
      if (t.made.filter((m) => m.p === p_person).length >= p_cap) return null;
      t.made.push({ uid: p_uid, p: p_person, spec: copy(p_spec) });
      return copy({ uid: p_uid, spec: p_spec });
    },
    my_companions({ p_person }) { return copy(t.made.filter((m) => m.p === p_person).reverse().map((m) => ({ uid: m.uid, spec: m.spec }))); },
    drop_companion({ p_person, p_uid }) {
      const n = t.made.length;
      t.made = t.made.filter((m) => !(m.uid === p_uid && m.p === p_person));
      if (t.made.length === n) return false;
      fn.clear_thread({ p_person, p_companion: p_uid });
      return true;
    },
    export_person({ p_person }) {
      const p = t.people.get(p_person);
      const l = t.plans.get(p_person);
      return copy({
        you: {
          name: p.name, since: p.at, lastSeen: p.seen, inviteCode: p.invite, cameByInvitation: Boolean(p.by), extraMessages: p.bonus, extraMessagesUntil: p.bonusUntil,
          saidUnder18: p.ageStop, tookThatBack: p.ageCleared, paymentCustomer: p.customer
        },
        cancelReasons: t.cancelNotes.filter((c) => c.p === p_person).map((c) => ({ plan: c.plan, reason: c.reason, at: c.at })),
        steps: [...t.eventPeople].filter(([k]) => k.endsWith('|' + p_person)).map(([k, day]) => ({ step: k.split('|')[0], firstOn: day })),
        plan: l ? { plan: l.plan, until: l.until, cancelledAt: l.cancelledAt } : null,
        messages: t.messages.filter((m) => m.p === p_person).map((m) => ({ with: m.c, who: m.who, kind: m.kind, body: m.body, at: m.at })),
        memories: t.memories.filter((m) => m.p === p_person).map((m) => ({ with: m.c, fact: m.fact, at: m.at })),
        companionsYouMade: t.made.filter((m) => m.p === p_person).map((m) => ({ ...m.spec, uid: m.uid })),
        reports: t.reports.filter((r) => r.p === p_person).map((r) => ({ with: r.companion, body: r.body, reason: r.reason, details: r.details, at: r.at })),
        waitlist: t.waitlist.filter((w) => w.p === p_person).map((w) => ({ email: w.email, plan: w.plan, at: w.at })),
        usage: [...t.usage].filter(([k]) => k.startsWith(p_person + '|')).map(([k, row]) => ({ day: k.split('|')[2], kind: k.split('|')[1], units: row.units })),
        uses: t.ledger.filter((e) => e.p === p_person).map((e) => ({ kind: e.kind, units: e.units, at: e.at, givenBackAt: e.refunded }))
      });
    },
    delete_person({ p_person }) {
      t.waitlist = t.waitlist.filter((w) => w.p !== p_person);
      t.cancelNotes = t.cancelNotes.filter((c) => c.p !== p_person);
      t.reports = t.reports.filter((r) => r.p !== p_person);
      t.ledger.forEach((e) => { if (e.p === p_person) e.p = null; });
      ['messages', 'memories', 'made'].forEach((k) => { t[k] = t[k].filter((x) => x.p !== p_person); });
      t.threads.forEach((r, k) => { if (r.p === p_person) t.threads.delete(k); });
      t.sessions.forEach((s, k) => { if (s.p === p_person) t.sessions.delete(k); });
      t.usage.forEach((r, k) => { if (k.startsWith(p_person + '|')) t.usage.delete(k); });
      t.eventPeople.forEach((r, k) => { if (k.endsWith('|' + p_person)) t.eventPeople.delete(k); });
      t.people.forEach((p) => { if (p.by === p_person) p.by = null; });
      t.plans.delete(p_person);
      t.people.delete(p_person);
      return null;
    },
    owner_waitlist() { return copy(waiting().sort((a, b) => (a.at < b.at ? -1 : 1))); },
    sweep() {
      const was = t.settings.get('swept_at');
      if (was && now() - new Date(was) < 20 * 3600000) return false;
      t.settings.set('swept_at', iso());
      const old = (days) => new Date(now().getTime() - days * 86400000).toISOString();
      t.address.forEach((r, k) => { if (k.split('|')[2] < old(2).slice(0, 10)) t.address.delete(k); });
      t.ledger = t.ledger.filter((e) => e.day >= old(180).slice(0, 10));
      [...t.people.values()].filter((p) => p.seen < old(60) && p.customer === null && !p.owner && !t.plans.has(p.id) && !t.waitlist.some((w) => w.p === p.id) && !t.reports.some((r) => r.p === p.id) &&
        ![...t.threads.values()].some((r) => r.p === p.id && r.turns > 0) && !t.made.some((m) => m.p === p.id) &&
        ![...t.sessions.values()].some((x) => x.p === p.id && x.kind === 'backup')).forEach((p) => fn.delete_person({ p_person: p.id }));
      return true;
    },
    still_charged() { return [...t.people.values()].filter((p) => p.ageStop && p.charging).sort((a, b) => (a.seen < b.seen ? 1 : -1)).slice(0, 20).map((p) => p.id); },
    get_setting({ p_key }) { return t.settings.has(p_key) ? copy(t.settings.get(p_key)) : null; },
    claim_owner({ p_person, p_code_hash }) {
      const code = t.settings.get('owner_code');
      if (!code || code.hash !== p_code_hash) return false;
      t.settings.delete('owner_code');
      t.people.get(p_person).owner = true;
      return true;
    },
    owner_view({ p_days = 30 }) {
      // Its argument is an integer: Postgres has no owner_view for a bigger number, or for a fraction.
      if (!Number.isInteger(p_days) || Math.abs(p_days) > 2147483647) fail('function public.owner_view(bigint) does not exist');
      const from = new Date(now().getTime() - (Math.min(Math.max(p_days, 1), 90) - 1) * 86400000).toISOString().slice(0, 10);
      const tally = (list) => list.reduce((out, k) => { out[k] = (out[k] || 0) + 1; return out; }, {});
      const plans = [...t.plans.values()].filter((l) => inForce(l) && l.source !== 'owner');
      const urgent = (r) => (['underage', 'dangerous'].includes(r.reason) ? 0 : 1);
      const open = t.reports.filter((r) => r.status === 'open').sort((a, b) => urgent(a) - urgent(b) || a.id - b.id);
      const steps = {};
      t.events.forEach((n, k) => { const [name, day] = k.split('|'); if (day >= from) steps[name] = (steps[name] || 0) + n; });
      const byCompanion = {};
      t.threads.forEach((r) => { if (r.c.startsWith('made-')) return; const c = byCompanion[r.c] = byCompanion[r.c] || { uid: r.c, people: 0, turns: 0 }; c.people += 1; c.turns += r.turns; });
      return copy({
        database: t.bytes, people: t.people.size, activeToday: [...t.people.values()].filter((p) => p.seen.slice(0, 10) === today()).length,
        newPeople: [...t.people.values()].filter((p) => p.at.slice(0, 10) >= from).length,
        paying: tally(plans.map((l) => l.plan)), cancelled: plans.filter((l) => l.cancelledAt).length, waiting: tally(waiting().map((w) => w.plan)),
        steps, stepPeople: tally([...t.eventPeople].filter(([, day]) => day >= from).map(([k]) => k.split('|')[0])),
        days: [...t.site].map(([k, r]) => ({ kind: k.split('|')[0], day: k.split('|')[1], units: r.units, cost: r.cost })).filter((r) => r.day >= from).sort((a, b) => (a.day < b.day ? 1 : -1)),
        companions: Object.values(byCompanion).sort((a, b) => b.turns - a.turns).slice(0, 12),
        reasons: t.cancelNotes.filter((c) => c.reason).slice(-20).reverse(),
        openReports: open.length,
        reports: open.slice(0, 50).map((r) => ({ id: r.id, companion: r.companion, body: r.body, reason: r.reason, details: r.details, at: r.at }))
      });
    }
  };

  return {
    tables: t,
    async rpc(name, args = {}) {
      if (!Object.hasOwn(fn, name)) throw new Error('db: no function ' + name);
      // Postgres holds neither half a character nor the one numbered nought.
      JSON.stringify(args, (k, v) => (typeof v === 'string' && (!v.isWellFormed() || v.includes('\u0000')) ? fail('unsupported character in ' + k) : v));
      return fn[name](args);
    }
  };
}
