-- ==========================================================================
-- Zero Cost AI Dating — the server's tables
--
-- Everything a browser must not be able to decide for itself: who a visitor
-- is, what plan they are on, what they have used today, and what a companion
-- remembers about them. Only the server's own key reaches any of it. Every
-- table has row level security on and no policy, and the two roles a browser
-- can use are granted nothing, so a leaked publishable key opens nothing.
--
-- Days are UTC throughout, because the free AI allowance resets at 00:00 UTC.
-- ==========================================================================

create table public.people (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  name text check (char_length(name) between 1 and 40),
  is_owner boolean not null default false,
  invite_code text not null unique,
  invited_by uuid references public.people (id) on delete set null,
  -- The payment service's own id for them, once they have ever paid.
  customer text check (char_length(customer) <= 100),
  bonus_until timestamptz,
  bonus_units integer not null default 0 check (bonus_units between 0 and 200),
  -- Set when somebody says they are under 18. `age_cleared` is the one time
  -- they may say it was a slip.
  age_stop boolean not null default false,
  age_cleared boolean not null default false
);
create index people_invited_by on public.people (invited_by);

-- A visitor proves who they are with a random token. Only its SHA-256 is kept,
-- so this table is no use to anybody who reads it. `backup` rows are the
-- private code that brings a visitor's chats to another device.
create table public.sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  person_id uuid not null references public.people (id) on delete cascade,
  kind text not null default 'device' check (kind in ('device', 'backup')),
  created_at timestamptz not null default now()
);
create index sessions_person on public.sessions (person_id);
create unique index sessions_one_backup on public.sessions (person_id) where kind = 'backup';

create table public.plans (
  person_id uuid primary key references public.people (id) on delete cascade,
  plan text not null check (plan in ('plus', 'action')),
  until timestamptz not null,
  source text not null,
  cancelled_at timestamptz,
  updated_at timestamptz not null default now()
);

-- One row for each payment event already applied, so a webhook delivered twice
-- moves nobody's end date twice.
create table public.plan_events (
  event_id text primary key,
  person_id uuid references public.people (id) on delete set null,
  plan text not null,
  until timestamptz,
  created_at timestamptz not null default now()
);
create index plan_events_person on public.plan_events (person_id);

create table public.cancel_notes (
  id bigint generated always as identity primary key,
  person_id uuid references public.people (id) on delete set null,
  plan text not null,
  reason text check (char_length(reason) <= 300),
  created_at timestamptz not null default now()
);
create index cancel_notes_person on public.cancel_notes (person_id);

-- Usage. `ledger` is every use; the two day tables are its running totals and
-- the rows spend() locks, so two requests at once cannot both take the last one.
create table public.ledger (
  id bigint generated always as identity primary key,
  person_id uuid references public.people (id) on delete set null,
  kind text not null check (kind ~ '^[a-z_]{2,20}$'),
  day date not null,
  units integer not null check (units > 0),
  cost numeric(12, 4) not null default 0 check (cost >= 0),
  refunded_at timestamptz,
  created_at timestamptz not null default now()
);
create index ledger_person on public.ledger (person_id, kind, day);

create table public.usage_days (
  person_id uuid not null references public.people (id) on delete cascade,
  kind text not null,
  day date not null,
  units integer not null default 0,
  cost numeric(12, 4) not null default 0,
  primary key (person_id, kind, day)
);

create table public.site_days (
  kind text not null,
  day date not null,
  units integer not null default 0,
  cost numeric(14, 4) not null default 0,
  primary key (kind, day)
);

-- What an address has done today, by the hash of the address and nothing else.
create table public.address_days (
  address_hash text not null,
  what text not null,
  day date not null,
  n integer not null default 0,
  primary key (address_hash, what, day)
);

create table public.threads (
  person_id uuid not null references public.people (id) on delete cascade,
  companion text not null check (companion ~ '^[a-z0-9-]{2,60}$'),
  started_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  turns integer not null default 0,
  summary text not null default '' check (char_length(summary) <= 1200),
  daily_on date,
  read_to bigint not null default 0,
  scene jsonb,
  primary key (person_id, companion)
);

create table public.messages (
  id bigint generated always as identity primary key,
  person_id uuid not null references public.people (id) on delete cascade,
  companion text not null,
  who text not null check (who in ('you', 'them')),
  kind text not null default 'chat' check (kind in ('chat', 'daily', 'scene', 'photo', 'note')),
  body text not null check (char_length(body) between 1 and 2000),
  meta jsonb,
  created_at timestamptz not null default now()
);
create index messages_thread on public.messages (person_id, companion, id desc);

create table public.memories (
  id bigint generated always as identity primary key,
  person_id uuid not null references public.people (id) on delete cascade,
  companion text not null,
  slot text not null check (char_length(slot) between 1 and 80),
  fact text not null check (char_length(fact) between 3 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (person_id, companion, slot)
);

create table public.made_companions (
  uid text primary key check (uid ~ '^made-[a-z0-9]{12}$'),
  person_id uuid not null references public.people (id) on delete cascade,
  spec jsonb not null,
  created_at timestamptz not null default now()
);
create index made_companions_person on public.made_companions (person_id);

create table public.reports (
  id bigint generated always as identity primary key,
  person_id uuid references public.people (id) on delete set null,
  companion text not null,
  message_id bigint,
  body text check (char_length(body) <= 2000),
  reason text not null check (reason in ('sexual', 'hurtful', 'underage', 'dangerous', 'wrong', 'other')),
  details text check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now()
);
create index reports_person on public.reports (person_id);
create index reports_open on public.reports (created_at desc) where status = 'open';

create table public.waitlist (
  email text primary key check (email = lower(email) and char_length(email) between 5 and 200),
  plan text not null check (plan in ('plus', 'action')),
  person_id uuid references public.people (id) on delete set null,
  created_at timestamptz not null default now()
);
create index waitlist_person on public.waitlist (person_id);

-- The funnel: how many times each step happened on a day, and how many
-- different visitors have ever reached it. No page address, no device, no
-- referrer, nothing about anybody.
create table public.event_days (
  name text not null,
  day date not null,
  n integer not null default 0,
  primary key (name, day)
);
create table public.event_people (
  name text not null,
  person_id uuid not null references public.people (id) on delete cascade,
  day date not null,
  primary key (name, person_id)
);
create index event_people_person on public.event_people (person_id);

-- Things the owner can change without a deploy, and the hashed owner code.
create table public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Signs the addresses photos are shown at. Made here, so nobody has ever seen it.
insert into public.settings (key, value)
values ('photo_secret', to_jsonb(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')));

do $$
declare t text;
begin
  foreach t in array array['people','sessions','plans','plan_events','cancel_notes','ledger','usage_days','site_days',
    'address_days','threads','messages','memories','made_companions','reports','waitlist','event_days','event_people','settings']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to service_role;

-- --------------------------------------------------------------------------
-- Functions. Each does in one step what several requests could interleave.
-- --------------------------------------------------------------------------

create function public.utc_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'utc')::date $$;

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
 * earns nothing. Ten friends is the most one person is thanked for.
 */
create function public.thank_inviter(p_person uuid, p_units integer, p_days integer) returns boolean
language plpgsql set search_path = '' as $$
declare v_from uuid; v_done integer;
begin
  select invited_by into v_from from public.people where id = p_person and bonus_until is null for update;
  if v_from is null then return false; end if;
  update public.people set bonus_units = p_units, bonus_until = now() + make_interval(days => p_days) where id = p_person;
  select count(*) into v_done from public.people where invited_by = v_from and bonus_until is not null and id <> p_person;
  if v_done < 10 then
    update public.people
    set bonus_units = p_units, bonus_until = greatest(coalesce(bonus_until, now()), now()) + make_interval(days => p_days)
    where id = v_from;
  end if;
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
    'owner', p.is_owner,
    'invite', p.invite_code,
    'plan', case when l.until > now() then l.plan else 'free' end,
    'until', case when l.until > now() then l.until end,
    'cancelled', coalesce(l.until > now() and l.cancelled_at is not null, false),
    'bonus', case when p.bonus_until > now() then p.bonus_units else 0 end,
    'bonusUntil', case when p.bonus_until > now() then p.bonus_until end,
    'paying', p.customer is not null,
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
 * site today. Null means no cap. The site's row is always locked before the
 * person's, so two calls can never wait on each other.
 */
create function public.spend(p_person uuid, p_kind text, p_units integer, p_cost numeric,
  p_person_cap integer default null, p_site_cap numeric default null, p_per text default 'day') returns jsonb
language plpgsql set search_path = '' as $$
declare v_day date := public.utc_today(); v_site numeric; v_used integer; v_id bigint;
begin
  if p_units is null or p_units < 1 then raise exception 'units must be at least 1'; end if;
  if p_cost is null or p_cost < 0 then raise exception 'cost cannot be negative'; end if;
  if p_per not in ('day', 'month') then raise exception 'per must be day or month'; end if;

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
 * A plan that was cancelled stays cancelled unless this moves its end date on
 * or changes what it is: a payment service reports a cancelled plan again and
 * again until it ends, and each report would otherwise un-cancel it.
 */
create function public.set_plan(p_person uuid, p_plan text, p_until timestamptz, p_source text,
  p_event text default null, p_customer text default null) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_customer is not null then
    update public.people set customer = p_customer where id = p_person;
  end if;
  if p_event is not null then
    insert into public.plan_events (event_id, person_id, plan, until) values (p_event, p_person, p_plan, p_until)
    on conflict (event_id) do nothing;
    if not found then return false; end if;
  end if;
  if p_plan = 'free' or p_until is null then
    delete from public.plans where person_id = p_person;
    return true;
  end if;
  insert into public.plans as l (person_id, plan, until, source) values (p_person, p_plan, p_until, p_source)
  on conflict (person_id) do update
    set plan = excluded.plan, until = excluded.until, source = excluded.source, updated_at = now(),
      cancelled_at = case when excluded.until > l.until or excluded.plan <> l.plan then null else l.cancelled_at end;
  return true;
end $$;

create function public.customer_of(p_person uuid) returns text
language sql stable set search_path = '' as $$ select customer from public.people where id = p_person $$;

/** Stop a plan renewing. It runs to its end date; nothing is taken away. */
create function public.cancel_plan(p_person uuid, p_reason text default null) returns jsonb
language plpgsql set search_path = '' as $$
declare l public.plans;
begin
  update public.plans set cancelled_at = coalesce(cancelled_at, now()), updated_at = now()
  where person_id = p_person and until > now() returning * into l;
  if l.person_id is null then return null; end if;
  insert into public.cancel_notes (person_id, plan, reason) values (p_person, l.plan, nullif(left(btrim(p_reason), 300), ''));
  return jsonb_build_object('plan', l.plan, 'until', l.until, 'source', l.source);
end $$;

create function public.resume_plan(p_person uuid) returns jsonb
language sql set search_path = '' as $$
  update public.plans set cancelled_at = null, updated_at = now()
  where person_id = p_person and until > now()
  returning jsonb_build_object('plan', plan, 'until', until, 'source', source)
$$;

/**
 * Save messages and move the thread on. Keeps the newest 600 of a thread: more
 * than anybody scrolls back through, and a bound on what one person can store.
 */
create function public.say(p_person uuid, p_companion text, p_messages jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_out jsonb; v_yours integer; v_top bigint;
begin
  insert into public.threads (person_id, companion) values (p_person, p_companion) on conflict do nothing;
  with put as (
    insert into public.messages (person_id, companion, who, kind, body, meta)
    select p_person, p_companion, m ->> 'who', coalesce(m ->> 'kind', 'chat'), m ->> 'body', nullif(m -> 'meta', 'null'::jsonb)
    from jsonb_array_elements(p_messages) with ordinality as t (m, n) order by n
    returning id, who, kind, body, meta, created_at
  )
  select jsonb_agg(jsonb_build_object('id', id, 'who', who, 'kind', kind, 'body', body, 'meta', meta, 'at', created_at) order by id),
         count(*) filter (where who = 'you'), max(id)
  into v_out, v_yours, v_top from put;
  -- Somebody who has just written is looking at the answer, so it is read.
  update public.threads set last_at = now(), turns = turns + v_yours, read_to = case when v_yours > 0 then v_top else read_to end
  where person_id = p_person and companion = p_companion;
  delete from public.messages where person_id = p_person and companion = p_companion and id <= (
    select id from public.messages where person_id = p_person and companion = p_companion order by id desc offset 600 limit 1);
  return coalesce(v_out, '[]'::jsonb);
end $$;

/** Keep a fact. A slot already filled is replaced; past the plan's cap the oldest goes. */
create function public.remember(p_person uuid, p_companion text, p_slot text, p_fact text, p_cap integer) returns jsonb
language plpgsql set search_path = '' as $$
declare v jsonb;
begin
  insert into public.memories as m (person_id, companion, slot, fact) values (p_person, p_companion, p_slot, p_fact)
  on conflict (person_id, companion, slot) do update set fact = excluded.fact, updated_at = now()
  returning jsonb_build_object('id', m.id, 'slot', m.slot, 'fact', m.fact) into v;
  delete from public.memories where person_id = p_person and companion = p_companion and id in (
    select id from public.memories where person_id = p_person and companion = p_companion order by updated_at desc, id desc offset least(greatest(p_cap, 1), 60));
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
    'people', (select count(*) from public.people),
    'activeToday', (select count(*) from public.people where seen_at >= (public.utc_today()::timestamp at time zone 'utc')),
    'newPeople', (select count(*) from public.people, span where created_at >= (span.from_day::timestamp at time zone 'utc')),
    'paying', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from public.plans where until > now() group by plan) x),
    'cancelled', (select count(*) from public.plans where until > now() and cancelled_at is not null),
    'waiting', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from public.waitlist group by plan) x),
    'steps', (select coalesce(jsonb_object_agg(name, n), '{}'::jsonb) from (select e.name, sum(e.n) n from public.event_days e, span where e.day >= span.from_day group by e.name) x),
    'stepPeople', (select coalesce(jsonb_object_agg(name, n), '{}'::jsonb) from (select e.name, count(*) n from public.event_people e, span where e.day >= span.from_day group by e.name) x),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'kind', kind, 'units', units, 'cost', cost) order by day desc, kind), '[]'::jsonb) from public.site_days, span where day >= span.from_day),
    'companions', (select coalesce(jsonb_agg(jsonb_build_object('uid', companion, 'people', n, 'turns', t) order by t desc), '[]'::jsonb)
      from (select companion, count(*) n, sum(turns) t from public.threads where companion not like 'made-%' group by companion order by 3 desc limit 12) x),
    'reasons', (select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'reason', reason, 'at', created_at) order by created_at desc), '[]'::jsonb)
      from (select * from public.cancel_notes where reason is not null order by created_at desc limit 20) x),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'companion', companion, 'body', body, 'reason', reason, 'details', details, 'at', created_at) order by created_at desc), '[]'::jsonb)
      from (select * from public.reports where status = 'open' order by created_at desc limit 50) x))
$$;

/** Who asked to be told when plans open, for the owner to write to. */
create function public.owner_waitlist() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('email', email, 'plan', plan, 'at', created_at) order by created_at), '[]'::jsonb) from public.waitlist
$$;

/**
 * Throw away what is no longer needed, at most once in twenty hours: address
 * counts after two days, the use-by-use ledger after half a year (the day
 * totals stay), and visitors who never sent a message, have not been back for
 * sixty days and have no plan, code or made companion to come back to.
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
    and not exists (select 1 from public.sessions b where b.person_id = p.id and b.kind = 'backup');
  return true;
end $$;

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
    'memories', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'slot', slot, 'fact', fact) order by updated_at desc, id desc), '[]'::jsonb)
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
  delete from public.messages where person_id = p_person and companion = p_companion;
  delete from public.memories where person_id = p_person and companion = p_companion;
  delete from public.threads where person_id = p_person and companion = p_companion;
end $$;

create function public.set_name(p_person uuid, p_name text) returns void
language sql set search_path = '' as $$
  update public.people set name = nullif(btrim(left(p_name, 40)), '') where id = p_person
$$;

create function public.set_age_stop(p_person uuid, p_stop boolean) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_stop then
    update public.people set age_stop = true where id = p_person;
    return true;
  end if;
  update public.people set age_stop = false, age_cleared = true where id = p_person and age_stop and not age_cleared;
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

create function public.join_waitlist(p_email text, p_plan text, p_person uuid default null) returns void
language sql set search_path = '' as $$
  insert into public.waitlist (email, plan, person_id) values (lower(btrim(p_email)), p_plan, p_person)
  on conflict (email) do update set plan = excluded.plan, person_id = coalesce(excluded.person_id, public.waitlist.person_id)
$$;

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
  delete from public.made_companions where uid = p_uid and person_id = p_person;
  if not found then return false; end if;
  perform public.clear_thread(p_person, p_uid);
  return true;
end $$;

/** Everything held about a person, for them to download. */
create function public.export_person(p_person uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'you', (select jsonb_build_object('name', name, 'since', created_at, 'inviteCode', invite_code) from public.people where id = p_person),
    'plan', (select jsonb_build_object('plan', plan, 'until', until, 'cancelledAt', cancelled_at) from public.plans where person_id = p_person),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'who', who, 'kind', kind, 'body', body, 'at', created_at) order by id), '[]'::jsonb) from public.messages where person_id = p_person),
    'memories', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'fact', fact, 'at', updated_at) order by id), '[]'::jsonb) from public.memories where person_id = p_person),
    'companionsYouMade', (select coalesce(jsonb_agg(spec order by created_at), '[]'::jsonb) from public.made_companions where person_id = p_person),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('with', companion, 'body', body, 'reason', reason, 'details', details, 'at', created_at) order by id), '[]'::jsonb) from public.reports where person_id = p_person),
    'waitlist', (select coalesce(jsonb_agg(jsonb_build_object('email', email, 'plan', plan, 'at', created_at)), '[]'::jsonb) from public.waitlist where person_id = p_person),
    'usage', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'kind', kind, 'units', units) order by day), '[]'::jsonb) from public.usage_days where person_id = p_person))
$$;

/** Delete a person and everything about them, the waiting list included. */
create function public.delete_person(p_person uuid) returns void
language plpgsql set search_path = '' as $$
begin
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
