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
  -- The payment service's own id for them, once they have ever asked to pay.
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
