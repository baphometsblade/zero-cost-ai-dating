-- ==========================================================================
-- Zero Cost AI Dating — what the server may do to its tables
--
-- Each function does in one step what several requests could interleave. The
-- tables are in the migration before this one. Only the server's own key may
-- run any of these: see the end.
-- ==========================================================================

-- What the tables turned out to need once the functions were tried hard.

-- One entry for each address and whoever gave it, so typing somebody else's
-- address neither shows that it was here already nor takes it over. `claim` is
-- the hash of a random key kept by a browser that joined before it had a
-- token, so the entry can be made theirs when they do start.
alter table public.waitlist drop constraint waitlist_pkey;
alter table public.waitlist add column id bigint generated always as identity primary key;
alter table public.waitlist add column claim text check (claim ~ '^[0-9a-f]{64}$');
create unique index waitlist_one on public.waitlist (email, person_id, claim) nulls not distinct;

-- Whether the last age stop was for saying so outright ("I'm 15") or for a word
-- a grown person can use too ("I'm in high school"). A slip of the second kind
-- can always be put right.
alter table public.people add column age_sure boolean not null default true;

-- A card was declined and the payment service is still trying it.
alter table public.plans add column owing boolean not null default false;

-- How many friends somebody has been thanked for. Kept here and not counted
-- from the friends, who may have deleted everything since.
alter table public.people add column thanked integer not null default 0;

-- `sent` is the name a page gave a message. One that arrives twice, even while
-- the first is still being answered, is saved once.
create unique index messages_sent on public.messages (person_id, companion, (meta ->> 'sent')) where who = 'you' and meta ? 'sent';

-- Whether the payment service could still charge them for anything, when it was
-- last heard from. That can be so with no plan left here, and `customer` only
-- says that they once asked to pay.
alter table public.people add column charging boolean not null default false;

revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

create function public.utc_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'utc')::date $$;

/**
 * Whether a plan is in force. A day longer than its date, so that a renewal
 * the payment service is late to mention locks nobody out. Pages show the date.
 */
create function public.in_force(p_until timestamptz) returns boolean
language sql stable set search_path = '' as $$ select coalesce(p_until + interval '1 day' > now(), false) $$;

/** Count one act by an address today, and say whether it is within the cap. */
create function public.address_ok(p_address text, p_what text, p_cap integer) returns boolean
language plpgsql set search_path = '' as $$
declare v_n integer;
begin
  insert into public.address_days as a (address_hash, what, day, n)
  values (p_address, p_what, public.utc_today(), 1)
  on conflict (address_hash, what, day) do update set n = a.n + 1
  returning a.n into v_n;
  return v_n <= p_cap;
end $$;

/**
 * Count one act by a visitor's address, within the wider share of whoever
 * connected. Somebody past their own cap is refused before the shared row is
 * touched, so trying again uses up nobody else's. Their own row is locked while
 * it is counted, so that is as true of a hundred requests at once. Past the
 * shared cap nothing is written: visitors' addresses can be made up, and each
 * would be one more row.
 */
create function public.share_ok(p_visitor text, p_near text, p_what text, p_cap integer, p_near_cap integer) returns boolean
language plpgsql set search_path = '' as $$
begin
  if (select n from public.address_days where address_hash = p_near and what = p_what and day = public.utc_today()) >= p_near_cap then return false; end if;
  insert into public.address_days as a (address_hash, what, day, n)
  values (p_visitor, p_what, public.utc_today(), 1)
  on conflict (address_hash, what, day) do update set n = a.n + 1 where a.n < p_cap;
  if not found then return false; end if;
  return p_near is null or public.address_ok(p_near, p_what, p_near_cap);
end $$;

/** A new visitor. The token is hashed before it gets here. */
create function public.start_person(p_token_hash text, p_invite_code text, p_invited_by_code text default null) returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid; v_from uuid;
begin
  if p_invited_by_code is not null then
    select id into v_from from public.people where invite_code = p_invited_by_code;
  end if;
  insert into public.people (invite_code, invited_by) values (p_invite_code, v_from) returning id into v_id;
  insert into public.sessions (token_hash, person_id) values (p_token_hash, v_id);
  return v_id;
end $$;

/**
 * An invited friend has sent their first message: both get the extra messages.
 * Counted then, and not when the link is opened, so opening it over and over
 * earns nothing. Ten friends is the most one person is ever thanked for. Whoever
 * invited them is locked first, as deleting that person does.
 */
create function public.thank_inviter(p_person uuid, p_units integer, p_days integer) returns boolean
language plpgsql set search_path = '' as $$
declare v_from uuid;
begin
  select invited_by into v_from from public.people where id = p_person and bonus_until is null;
  if v_from is null then return false; end if;
  perform 1 from public.people where id = v_from for update;
  update public.people set bonus_units = p_units, bonus_until = now() + make_interval(days => p_days) where id = p_person and bonus_until is null;
  if not found then return false; end if;
  update public.people
  set thanked = thanked + 1, bonus_units = p_units, bonus_until = greatest(coalesce(bonus_until, now()), now()) + make_interval(days => p_days)
  where id = v_from and thanked < 10;
  return true;
end $$;

/** Who a token belongs to, with the plan that is in force right now. */
create function public.who_is(p_token_hash text) returns jsonb
language plpgsql set search_path = '' as $$
declare v jsonb; v_id uuid;
begin
  select p.id, jsonb_build_object(
    'id', p.id,
    'name', p.name,
    'ageStop', p.age_stop,
    'ageCleared', p.age_cleared,
    'ageSure', p.age_sure,
    'owner', p.is_owner,
    'invite', p.invite_code,
    'invited', p.invited_by is not null and p.bonus_until is null,
    'plan', case when public.in_force(l.until) then l.plan else 'free' end,
    'until', case when public.in_force(l.until) then l.until end,
    'cancelled', public.in_force(l.until) and l.cancelled_at is not null,
    'owing', public.in_force(l.until) and l.owing,
    'given', public.in_force(l.until) and l.source = 'owner',
    'bonus', case when p.bonus_until > now() then p.bonus_units else 0 end,
    'bonusUntil', case when p.bonus_until > now() then p.bonus_until end,
    'paying', p.customer is not null,
    'charging', p.charging,
    'account', exists (select 1 from public.sessions b where b.person_id = p.id and b.kind = 'backup'))
  into v_id, v
  from public.sessions s
  join public.people p on p.id = s.person_id
  left join public.plans l on l.person_id = p.id
  where s.token_hash = p_token_hash and s.kind = 'device';
  if v_id is not null then
    update public.people set seen_at = now() where id = v_id and seen_at < now() - interval '1 hour';
  end if;
  return v;
end $$;

/**
 * Check two caps and record a use, in one step. `p_person_cap` is in units for
 * this person over the day or the month; `p_site_cap` is in cost for the whole
 * site today. Null means no cap. The person is locked first, then the site's
 * row, then the person's day. Everything that needs more than one of them takes
 * them in that order, so two calls can never wait on each other.
 */
create function public.spend(p_person uuid, p_kind text, p_units integer, p_cost numeric,
  p_person_cap integer default null, p_site_cap numeric default null, p_per text default 'day') returns jsonb
language plpgsql set search_path = '' as $$
declare v_day date := public.utc_today(); v_site numeric; v_used integer; v_id bigint;
begin
  if p_units is null or p_units < 1 then raise exception 'units must be at least 1'; end if;
  if p_cost is null or p_cost < 0 then raise exception 'cost cannot be negative'; end if;
  if p_per not in ('day', 'month') then raise exception 'per must be day or month'; end if;

  perform 1 from public.people where id = p_person for key share;
  insert into public.site_days (kind, day) values (p_kind, v_day) on conflict do nothing;
  select cost into v_site from public.site_days where kind = p_kind and day = v_day for update;
  insert into public.usage_days (person_id, kind, day) values (p_person, p_kind, v_day) on conflict do nothing;
  perform 1 from public.usage_days where person_id = p_person and kind = p_kind and day = v_day for update;

  select coalesce(sum(units), 0) into v_used from public.usage_days
  where person_id = p_person and kind = p_kind
    and day >= case when p_per = 'month' then date_trunc('month', v_day)::date else v_day end;

  if p_person_cap is not null and v_used + p_units > p_person_cap then
    return jsonb_build_object('ok', false, 'why', 'person', 'used', v_used, 'left', greatest(p_person_cap - v_used, 0));
  end if;
  if p_site_cap is not null and v_site + p_cost > p_site_cap then
    return jsonb_build_object('ok', false, 'why', 'site', 'used', v_used,
      'left', case when p_person_cap is null then null else greatest(p_person_cap - v_used, 0) end);
  end if;

  update public.site_days set units = units + p_units, cost = cost + p_cost where kind = p_kind and day = v_day;
  update public.usage_days set units = units + p_units, cost = cost + p_cost where person_id = p_person and kind = p_kind and day = v_day;
  insert into public.ledger (person_id, kind, day, units, cost) values (p_person, p_kind, v_day, p_units, p_cost) returning id into v_id;
  return jsonb_build_object('ok', true, 'entryId', v_id, 'used', v_used + p_units,
    'left', case when p_person_cap is null then null else greatest(p_person_cap - v_used - p_units, 0) end);
end $$;

/** Give a use back, once. With p_keep_cost the site has still paid for it. */
create function public.refund(p_entry bigint, p_keep_cost boolean default false) returns boolean
language plpgsql set search_path = '' as $$
declare e public.ledger;
begin
  update public.ledger set refunded_at = now() where id = p_entry and refunded_at is null returning * into e;
  if e.id is null then return false; end if;
  update public.site_days
  set units = units - e.units, cost = case when p_keep_cost then cost else greatest(cost - e.cost, 0) end
  where kind = e.kind and day = e.day;
  update public.usage_days
  set units = greatest(units - e.units, 0), cost = case when p_keep_cost then cost else greatest(cost - e.cost, 0) end
  where person_id = e.person_id and kind = e.kind and day = e.day;
  return true;
end $$;

/** Replace the cost that was guessed before the work with what it came to. */
create function public.settle(p_entry bigint, p_cost numeric) returns boolean
language plpgsql set search_path = '' as $$
declare e public.ledger;
begin
  if p_cost is null or p_cost < 0 then raise exception 'cost cannot be negative'; end if;
  select * into e from public.ledger where id = p_entry and refunded_at is null for update;
  if e.id is null then return false; end if;
  update public.ledger set cost = p_cost where id = e.id;
  update public.site_days set cost = greatest(cost - e.cost + p_cost, 0) where kind = e.kind and day = e.day;
  update public.usage_days set cost = greatest(cost - e.cost + p_cost, 0)
  where person_id = e.person_id and kind = e.kind and day = e.day;
  return true;
end $$;

/**
 * Put a person on a plan until a date. The same event applied twice is one.
 * `p_cancelled` is what the payment service says about whether it will renew.
 * Left null, a plan that was cancelled stays cancelled unless this moves its
 * end date on or changes what it is. `p_charging` is whether it can still
 * charge them for anything; null leaves what was said before.
 *
 * One with 'owner' for its source is a plan the owner gave. It outlives what
 * they paid for before it, and gives way only to one as good that they pay for.
 *
 * False when there is no such person, or the event was applied before.
 */
create function public.set_plan(p_person uuid, p_plan text, p_until timestamptz, p_source text,
  p_event text default null, p_customer text default null, p_cancelled boolean default null, p_owing boolean default false,
  p_charging boolean default null) returns boolean
language plpgsql set search_path = '' as $$
begin
  -- Word about somebody who has since deleted everything. Answering calmly
  -- stops the payment service sending it again for days.
  if not exists (select 1 from public.people where id = p_person) then return false; end if;
  if p_event is not null then
    insert into public.plan_events (event_id, person_id, plan, until) values (p_event, p_person, p_plan, p_until)
    on conflict (event_id) do nothing;
    if not found then return false; end if;
  end if;
  update public.people set customer = coalesce(p_customer, customer), charging = coalesce(p_charging, charging) where id = p_person;
  if p_plan = 'free' or p_until is null then
    delete from public.plans where person_id = p_person and (source <> 'owner' or p_source = 'owner');
    return true;
  end if;
  insert into public.plans as l (person_id, plan, until, source, cancelled_at, owing)
  values (p_person, p_plan, p_until, p_source, case when p_cancelled then now() end, coalesce(p_owing, false))
  on conflict (person_id) do update
    set plan = excluded.plan, source = excluded.source, owing = excluded.owing, updated_at = now(),
      -- The days a declined card is given are given once, however many periods go by unpaid.
      until = case when l.owing and excluded.owing then least(l.until, excluded.until) else excluded.until end,
      cancelled_at = case
        when p_cancelled then coalesce(l.cancelled_at, now())
        when p_cancelled is null and excluded.until <= l.until and excluded.plan = l.plan then l.cancelled_at
      end
    where l.source <> 'owner' or p_source = 'owner' or not public.in_force(l.until)
      or (excluded.plan = 'action', excluded.until) >= (l.plan = 'action', l.until);
  return true;
end $$;

create function public.customer_of(p_person uuid) returns text
language sql stable set search_path = '' as $$ select customer from public.people where id = p_person $$;

/** Keep the payment service's id for somebody. Of two made at once the first stays, and is what both are told. */
create function public.set_customer(p_person uuid, p_customer text) returns text
language sql set search_path = '' as $$
  update public.people set customer = coalesce(customer, p_customer) where id = p_person returning customer
$$;

/** Stop a plan renewing. It runs to its end date; nothing is taken away. */
create function public.cancel_plan(p_person uuid) returns jsonb
language sql set search_path = '' as $$
  update public.plans set cancelled_at = coalesce(cancelled_at, now()), updated_at = now()
  where person_id = p_person and public.in_force(until)
  returning jsonb_build_object('plan', plan, 'until', until, 'source', source)
$$;

/** Why they cancelled, for the owner to read. It is only words: it cancels nothing, however late it is sent. */
create function public.cancel_reason(p_person uuid, p_plan text, p_reason text) returns void
language sql set search_path = '' as $$
  insert into public.cancel_notes (person_id, plan, reason) values (p_person, p_plan, left(btrim(p_reason), 300))
$$;

create function public.resume_plan(p_person uuid) returns jsonb
language sql set search_path = '' as $$
  update public.plans set cancelled_at = null, updated_at = now()
  where person_id = p_person and public.in_force(until)
  returning jsonb_build_object('plan', plan, 'until', until, 'source', source)
$$;

/**
 * Save messages and move the thread on. Keeps the newest 600 of a thread: more
 * than anybody scrolls back through, and a bound on what one person can store.
 * Null, with nothing saved, when one of them has been saved before: said_before()
 * has what was answered to it.
 */
create function public.say(p_person uuid, p_companion text, p_messages jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_out jsonb; v_yours integer; v_top bigint;
begin
  -- The person before the chat, as deleting them does. Then the chat is held
  -- until this is done, so that one being cleared meanwhile is cleared of this too.
  perform 1 from public.people where id = p_person for key share;
  insert into public.threads (person_id, companion) values (p_person, p_companion)
  on conflict (person_id, companion) do update set last_at = now();
  begin
    with put as (
      insert into public.messages (person_id, companion, who, kind, body, meta)
      select p_person, p_companion, m ->> 'who', coalesce(m ->> 'kind', 'chat'), m ->> 'body', nullif(m -> 'meta', 'null'::jsonb)
      from jsonb_array_elements(p_messages) with ordinality as t (m, n) order by n
      returning id, who, kind, body, meta, created_at
    )
    select jsonb_agg(jsonb_build_object('id', id, 'who', who, 'kind', kind, 'body', body, 'meta', meta, 'at', created_at) order by id),
           count(*) filter (where who = 'you'), max(id)
    into v_out, v_yours, v_top from put;
  exception when unique_violation then
    return null;
  end;
  -- Somebody who has just written is looking at the answer, so it is read.
  update public.threads set last_at = now(), turns = turns + v_yours, read_to = case when v_yours > 0 then v_top else read_to end
  where person_id = p_person and companion = p_companion;
  delete from public.messages where person_id = p_person and companion = p_companion and id <= (
    select id from public.messages where person_id = p_person and companion = p_companion order by id desc offset 600 limit 1);
  return coalesce(v_out, '[]'::jsonb);
end $$;

/**
 * A message that was saved under this name, and what was answered to it: the
 * lines that were saved with it, which have the same time to the microsecond.
 */
create function public.said_before(p_person uuid, p_companion text, p_sent text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'who', m.who, 'kind', m.kind, 'body', m.body, 'meta', m.meta, 'at', m.created_at) order by m.id), '[]'::jsonb)
  from public.messages y
  join public.messages m on m.person_id = y.person_id and m.companion = y.companion and m.id >= y.id and m.created_at = y.created_at
  where y.person_id = p_person and y.companion = p_companion and y.who = 'you' and y.meta ? 'sent' and y.meta ->> 'sent' = p_sent
$$;

/**
 * Keep a fact. A slot already filled is replaced. A new one past the plan's cap
 * takes the place of the oldest, and only of that one: somebody whose plan has
 * ended keeps what they had, and the next fact does not wipe the rest.
 */
create function public.remember(p_person uuid, p_companion text, p_slot text, p_fact text, p_cap integer) returns jsonb
language plpgsql set search_path = '' as $$
declare v jsonb; v_id bigint; v_new boolean;
begin
  -- One at a time, or each of many at once would count without the others.
  perform 1 from public.people where id = p_person for update;
  insert into public.memories as m (person_id, companion, slot, fact) values (p_person, p_companion, p_slot, p_fact)
  on conflict (person_id, companion, slot) do update set fact = excluded.fact, updated_at = now()
  returning jsonb_build_object('id', m.id, 'slot', m.slot, 'fact', m.fact), m.id, m.xmax = 0 into v, v_id, v_new;
  if v_new and (select count(*) from public.memories where person_id = p_person and companion = p_companion) > least(greatest(p_cap, 1), 60) then
    delete from public.memories where id = (
      select id from public.memories where person_id = p_person and companion = p_companion and id <> v_id order by updated_at, id limit 1);
  end if;
  return v;
end $$;

/** Take today's daily message for a thread. Only the first caller gets true. */
create function public.claim_daily(p_person uuid, p_companion text, p_day date) returns boolean
language plpgsql set search_path = '' as $$
begin
  update public.threads set daily_on = p_day
  where person_id = p_person and companion = p_companion and (daily_on is null or daily_on < p_day);
  return found;
end $$;

create function public.note_event(p_name text, p_person uuid default null) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.event_days as e (name, day, n) values (p_name, public.utc_today(), 1)
  on conflict (name, day) do update set n = e.n + 1;
  if p_person is not null then
    insert into public.event_people (name, person_id, day) values (p_name, p_person, public.utc_today()) on conflict do nothing;
  end if;
end $$;

/** Swap the private code, so an old one stops working the moment there is a new one. */
create function public.set_backup(p_person uuid, p_token_hash text) returns void
language plpgsql set search_path = '' as $$
begin
  -- One at a time: of two asked for at once, the later one is the one that works.
  perform 1 from public.people where id = p_person for update;
  delete from public.sessions where person_id = p_person and kind = 'backup';
  insert into public.sessions (token_hash, person_id, kind) values (p_token_hash, p_person, 'backup');
end $$;

/** Sign a new device in with the private code. */
create function public.use_backup(p_backup_hash text, p_token_hash text) returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  select person_id into v_id from public.sessions where token_hash = p_backup_hash and kind = 'backup';
  if v_id is null then return null; end if;
  insert into public.sessions (token_hash, person_id) values (p_token_hash, v_id);
  delete from public.sessions where person_id = v_id and kind = 'device' and token_hash in (
    select token_hash from public.sessions where person_id = v_id and kind = 'device' order by created_at desc offset 10);
  return v_id;
end $$;

/** What the owner page shows: totals, never a person and never a message, except one somebody reported. */
create function public.owner_view(p_days integer default 30) returns jsonb
language sql stable set search_path = '' as $$
  with span as (select public.utc_today() - least(greatest(p_days, 1), 90) + 1 as from_day)
  select jsonb_build_object(
    'database', pg_database_size(current_database()),
    'people', (select count(*) from public.people),
    'activeToday', (select count(*) from public.people where seen_at >= (public.utc_today()::timestamp at time zone 'utc')),
    'newPeople', (select count(*) from public.people, span where created_at >= (span.from_day::timestamp at time zone 'utc')),
    'paying', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from public.plans where public.in_force(until) and source <> 'owner' group by plan) x),
    'cancelled', (select count(*) from public.plans where public.in_force(until) and source <> 'owner' and cancelled_at is not null),
    'waiting', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb)
      from (select plan, count(*) n from (select distinct on (email) plan from public.waitlist order by email, created_at desc, id desc) w group by plan) x),
    'steps', (select coalesce(jsonb_object_agg(name, n), '{}'::jsonb) from (select e.name, sum(e.n) n from public.event_days e, span where e.day >= span.from_day group by e.name) x),
    'stepPeople', (select coalesce(jsonb_object_agg(name, n), '{}'::jsonb) from (select e.name, count(*) n from public.event_people e, span where e.day >= span.from_day group by e.name) x),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'kind', kind, 'units', units, 'cost', cost) order by day desc, kind), '[]'::jsonb) from public.site_days, span where day >= span.from_day),
    'companions', (select coalesce(jsonb_agg(jsonb_build_object('uid', companion, 'people', n, 'turns', t) order by t desc), '[]'::jsonb)
      from (select companion, count(*) n, sum(turns) t from public.threads where companion not like 'made-%' group by companion order by 3 desc limit 12) x),
    'reasons', (select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'reason', reason, 'at', created_at) order by created_at desc), '[]'::jsonb)
      from (select * from public.cancel_notes where reason is not null order by created_at desc limit 20) x),
    'openReports', (select count(*) from public.reports where status = 'open'),
    -- The worst first and then the oldest, so a pile of new ones hides nothing.
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'companion', companion, 'body', body, 'reason', reason, 'details', details, 'at', created_at)
        order by reason in ('underage', 'dangerous') desc, id), '[]'::jsonb)
      from (select * from public.reports where status = 'open' order by reason in ('underage', 'dangerous') desc, id limit 50) x))
$$;

/** Who asked to be told when plans open, for the owner to write to. */
create function public.owner_waitlist() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('email', email, 'plan', plan, 'at', at) order by at, email), '[]'::jsonb)
  from (select distinct on (email) email, plan, min(created_at) over (partition by email) as at
        from public.waitlist order by email, created_at desc, id desc) x
$$;

/**
 * Throw away what is no longer needed, at most once in twenty hours: address
 * counts after two days, the use-by-use ledger after half a year (the day
 * totals stay), and visitors who never sent a message, have not been back for
 * sixty days and have no plan, code, made companion or place on the waiting
 * list to come back to. Somebody who reported something is kept as well: what
 * they wrote would stay, and without them nobody could delete it.
 */
create function public.sweep() returns boolean
language plpgsql set search_path = '' as $$
begin
  insert into public.settings as s (key, value) values ('swept_at', to_jsonb(now()))
  on conflict (key) do update set value = excluded.value, updated_at = now() where s.updated_at < now() - interval '20 hours';
  if not found then return false; end if;
  delete from public.address_days where day < public.utc_today() - 2;
  delete from public.ledger where day < public.utc_today() - 180;
  delete from public.people p
  where p.seen_at < now() - interval '60 days' and p.customer is null and not p.is_owner
    and not exists (select 1 from public.threads t where t.person_id = p.id and t.turns > 0)
    and not exists (select 1 from public.plans l where l.person_id = p.id)
    and not exists (select 1 from public.made_companions m where m.person_id = p.id)
    and not exists (select 1 from public.waitlist w where w.person_id = p.id)
    and not exists (select 1 from public.reports r where r.person_id = p.id)
    and not exists (select 1 from public.sessions b where b.person_id = p.id and b.kind = 'backup');
  return true;
end $$;

/** Who said they are under 18 and can still be charged, because the payment service could not be told. A few at a time. */
create function public.still_charged() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(id), '[]'::jsonb)
  from (select id from public.people where age_stop and charging order by seen_at desc limit 20) x
$$;

/** One conversation, newest `p_limit` messages, oldest first. Opening it reads it. */
create function public.thread_view(p_person uuid, p_companion text, p_before bigint default null, p_limit integer default 60) returns jsonb
language plpgsql set search_path = '' as $$
declare v_messages jsonb; v_top bigint; t public.threads;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'who', who, 'kind', kind, 'body', body, 'meta', meta, 'at', created_at) order by id), '[]'::jsonb), max(id)
  into v_messages, v_top
  from (select * from public.messages where person_id = p_person and companion = p_companion and (p_before is null or id < p_before)
        order by id desc limit least(greatest(p_limit, 1), 100)) x;
  if p_before is null then
    update public.threads set read_to = greatest(read_to, coalesce(v_top, 0)) where person_id = p_person and companion = p_companion;
  end if;
  select * into t from public.threads where person_id = p_person and companion = p_companion;
  return jsonb_build_object(
    'messages', v_messages,
    'memories', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'slot', slot, 'fact', fact, 'at', updated_at) order by updated_at desc, id desc), '[]'::jsonb)
                 from public.memories where person_id = p_person and companion = p_companion),
    'summary', coalesce(t.summary, ''), 'scene', t.scene, 'turns', coalesce(t.turns, 0),
    'startedAt', t.started_at, 'lastAt', t.last_at, 'dailyOn', t.daily_on);
end $$;

/** Every conversation a person has, latest first, with its last line and what is unread. */
create function public.chats_view(p_person uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('with', t.companion, 'at', t.last_at, 'turns', t.turns, 'dailyOn', t.daily_on,
      'last', m.body, 'lastWho', m.who, 'unread', (select count(*) from public.messages u
        where u.person_id = p_person and u.companion = t.companion and u.who = 'them' and u.id > t.read_to)) order by t.last_at desc), '[]'::jsonb)
  from public.threads t
  left join lateral (select body, who from public.messages where person_id = p_person and companion = t.companion order by id desc limit 1) m on true
  where t.person_id = p_person
$$;

create function public.set_scene(p_person uuid, p_companion text, p_scene jsonb) returns void
language sql set search_path = '' as $$
  update public.threads set scene = nullif(p_scene, 'null'::jsonb) where person_id = p_person and companion = p_companion
$$;

/** Move a date on from where it was. Of two answers to one step only the first does, and is told so. */
create function public.move_scene(p_person uuid, p_companion text, p_from jsonb, p_scene jsonb) returns boolean
language plpgsql set search_path = '' as $$
begin
  update public.threads set scene = nullif(p_scene, 'null'::jsonb)
  where person_id = p_person and companion = p_companion and scene = p_from;
  return found;
end $$;

create function public.set_summary(p_person uuid, p_companion text, p_summary text) returns void
language sql set search_path = '' as $$
  update public.threads set summary = left(p_summary, 1200) where person_id = p_person and companion = p_companion
$$;

create function public.edit_memory(p_person uuid, p_id bigint, p_fact text) returns jsonb
language sql set search_path = '' as $$
  update public.memories set fact = p_fact, updated_at = now() where id = p_id and person_id = p_person
  returning jsonb_build_object('id', id, 'slot', slot, 'fact', fact)
$$;

create function public.drop_memory(p_person uuid, p_id bigint) returns boolean
language plpgsql set search_path = '' as $$
begin
  delete from public.memories where id = p_id and person_id = p_person;
  return found;
end $$;

/** Forget a companion entirely: messages, memories and all. */
create function public.clear_thread(p_person uuid, p_companion text) returns void
language plpgsql set search_path = '' as $$
begin
  -- The chat itself first: it waits for anything being said in it, and nothing is said while it goes.
  delete from public.threads where person_id = p_person and companion = p_companion;
  delete from public.messages where person_id = p_person and companion = p_companion;
  delete from public.memories where person_id = p_person and companion = p_companion;
end $$;

create function public.set_name(p_person uuid, p_name text) returns void
language sql set search_path = '' as $$
  update public.people set name = nullif(btrim(left(p_name, 40)), '') where id = p_person
$$;

/**
 * Close every chat to somebody who says they are under 18, or open them again.
 * `p_sure` is whether they said it outright. That can be taken back once; a
 * word that only hints at it can be taken back each time.
 */
create function public.set_age_stop(p_person uuid, p_stop boolean, p_sure boolean default true) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_stop then
    update public.people set age_stop = true, age_sure = coalesce(p_sure, true) or (age_stop and age_sure) where id = p_person;
    return true;
  end if;
  update public.people set age_stop = false, age_cleared = age_cleared or age_sure
  where id = p_person and age_stop and not (age_sure and age_cleared);
  return found;
end $$;

/** Report a message, or the companion as a whole. The words are copied, so clearing the chat does not clear the report. */
create function public.file_report(p_person uuid, p_companion text, p_message bigint, p_reason text, p_details text) returns bigint
language plpgsql set search_path = '' as $$
declare v_body text; v_id bigint;
begin
  if (select count(*) from public.reports where person_id = p_person and created_at > now() - interval '1 day') >= 20 then return null; end if;
  if p_message is not null then
    select body into v_body from public.messages where id = p_message and person_id = p_person and companion = p_companion;
    if v_body is null then return null; end if;
  end if;
  insert into public.reports (person_id, companion, message_id, body, reason, details)
  values (p_person, p_companion, p_message, v_body, p_reason, nullif(btrim(left(p_details, 500)), '')) returning id into v_id;
  return v_id;
end $$;

create function public.close_report(p_id bigint) returns boolean
language plpgsql set search_path = '' as $$
begin
  update public.reports set status = 'done' where id = p_id and status = 'open';
  return found;
end $$;

/**
 * Ask to be told when plans open. With a person and the key their browser kept
 * from before it had a token, that earlier entry becomes theirs.
 */
create function public.join_waitlist(p_email text, p_plan text, p_person uuid default null, p_claim text default null) returns void
language plpgsql set search_path = '' as $$
declare v_email text := lower(btrim(p_email)); v_at timestamptz;
begin
  if p_person is not null and p_claim is not null then
    delete from public.waitlist where email = v_email and person_id is null and claim = p_claim returning created_at into v_at;
  end if;
  insert into public.waitlist (email, plan, person_id, claim, created_at)
  values (v_email, p_plan, p_person, case when p_person is null then p_claim end, coalesce(v_at, now()))
  on conflict (email, person_id, claim) do update set plan = excluded.plan;
end $$;

/** Keep a companion somebody made, up to their plan's cap. Null when they are at it. */
create function public.make_companion(p_person uuid, p_uid text, p_spec jsonb, p_cap integer) returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.people where id = p_person for update;
  if (select count(*) from public.made_companions where person_id = p_person) >= p_cap then return null; end if;
  insert into public.made_companions (uid, person_id, spec) values (p_uid, p_person, p_spec);
  return jsonb_build_object('uid', p_uid, 'spec', p_spec);
end $$;

create function public.my_companions(p_person uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('uid', uid, 'spec', spec) order by created_at desc), '[]'::jsonb)
  from public.made_companions where person_id = p_person
$$;

create function public.drop_companion(p_person uuid, p_uid text) returns boolean
language plpgsql set search_path = '' as $$
begin
  -- In the order everything else takes them, so that deleting everything at the
  -- same moment waits for this or this for it.
  perform 1 from public.people where id = p_person for key share;
  delete from public.made_companions where uid = p_uid and person_id = p_person;
  if not found then return false; end if;
  perform public.clear_thread(p_person, p_uid);
  return true;
end $$;

/** Everything held about a person, for them to download. */
create function public.export_person(p_person uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'you', (select jsonb_build_object('name', name, 'since', created_at, 'lastSeen', seen_at, 'inviteCode', invite_code, 'cameByInvitation', invited_by is not null,
      'extraMessages', bonus_units, 'extraMessagesUntil', bonus_until, 'saidUnder18', age_stop, 'tookThatBack', age_cleared, 'paymentCustomer', customer) from public.people where id = p_person),
    'plan', (select jsonb_build_object('plan', plan, 'until', until, 'cancelledAt', cancelled_at) from public.plans where person_id = p_person),
    'cancelReasons', (select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'reason', reason, 'at', created_at) order by id), '[]'::jsonb) from public.cancel_notes where person_id = p_person),
    'steps', (select coalesce(jsonb_agg(jsonb_build_object('step', name, 'firstOn', day) order by day, name), '[]'::jsonb) from public.event_people where person_id = p_person),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'who', who, 'kind', kind, 'body', body, 'at', created_at) order by id), '[]'::jsonb) from public.messages where person_id = p_person),
    'memories', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'fact', fact, 'at', updated_at) order by id), '[]'::jsonb) from public.memories where person_id = p_person),
    'companionsYouMade', (select coalesce(jsonb_agg(spec || jsonb_build_object('uid', uid) order by created_at), '[]'::jsonb) from public.made_companions where person_id = p_person),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'body', body, 'reason', reason, 'details', details, 'at', created_at) order by id), '[]'::jsonb) from public.reports where person_id = p_person),
    'waitlist', (select coalesce(jsonb_agg(jsonb_build_object('email', email, 'plan', plan, 'at', created_at)), '[]'::jsonb) from public.waitlist where person_id = p_person),
    'usage', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'kind', kind, 'units', units) order by day), '[]'::jsonb) from public.usage_days where person_id = p_person),
    'uses', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'units', units, 'at', created_at, 'givenBackAt', refunded_at) order by id), '[]'::jsonb) from public.ledger where person_id = p_person))
$$;

/**
 * Delete a person and everything about them, the waiting list included. They
 * are locked first, so what is being written for them is finished and nothing
 * more can start, and then their uses, which refund() and settle() lock before
 * the day's totals.
 */
create function public.delete_person(p_person uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.people where id = p_person for update;
  update public.ledger set person_id = null where person_id = p_person;
  delete from public.waitlist where person_id = p_person;
  delete from public.reports where person_id = p_person;
  delete from public.cancel_notes where person_id = p_person;
  delete from public.people where id = p_person;
end $$;

create function public.used_today(p_person uuid, p_kind text, p_per text default 'day') returns integer
language sql stable set search_path = '' as $$
  select coalesce(sum(units), 0)::integer from public.usage_days
  where person_id = p_person and kind = p_kind
    and day >= case when p_per = 'month' then date_trunc('month', public.utc_today())::date else public.utc_today() end
$$;

/** What a person has cost since they arrived, by kind. */
create function public.cost_totals(p_person uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(kind, jsonb_build_object('units', u, 'cost', c)), '{}'::jsonb)
  from (select kind, sum(units) u, sum(cost) c from public.usage_days where person_id = p_person group by kind) x
$$;

create function public.get_setting(p_key text) returns jsonb
language sql stable set search_path = '' as $$ select value from public.settings where key = p_key $$;

/** The owner code works once. */
create function public.claim_owner(p_person uuid, p_code_hash text) returns boolean
language plpgsql set search_path = '' as $$
begin
  delete from public.settings where key = 'owner_code' and value ->> 'hash' = p_code_hash;
  if not found then return false; end if;
  update public.people set is_owner = true where id = p_person;
  return true;
end $$;

-- Postgres lets everybody run a new function unless told otherwise.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- Finished photos. Private: a picture leaves only through the server, which
-- checks the plan first.
insert into storage.buckets (id, name, public) values ('companion-photos', 'companion-photos', false) on conflict (id) do nothing;
