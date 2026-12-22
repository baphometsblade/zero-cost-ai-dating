# The companions' server

The 31 companions need something a static page cannot give them: a memory a browser cannot edit,
an allowance a browser cannot refill, and a plan a browser cannot claim. That is this server. The
matching demo does not use it and still runs with nothing behind it.

```
browser ──/api/*──▶ Vercel (vercel.json, "rewrites") ──▶ Supabase Edge Function `api`
                                                              │ server/main.mjs
                                      ┌───────────────────────┼──────────────────────┐
                                      ▼                       ▼                      ▼
                              Postgres functions      private photo bucket    Cloudflare Workers AI
                              supabase/migrations     `companion-photos`      (only with a key set)
```

The page asks for `/api/...` on its own address, so the Content-Security-Policy stays at
`connect-src 'self'` for it, and there is no cross-origin request to allow. Every part is on a
free plan: Supabase Free, Vercel Hobby, and Cloudflare's 10,000 free neurons a day.

---

## What is where

| File | What it decides |
| --- | --- |
| `server/main.mjs` | Puts the real parts together. The only file that reads settings. |
| `server/app.mjs` | Every address under `/api/`, listed at its top, and what each plan comes with (`PLANS`). |
| `server/base.mjs` | Who is asking, and the calls to the database. The only file that holds its key. |
| `server/filter.mjs` | What a message is checked for before a companion sees it, and what a language model wrote before a visitor does. |
| `server/remember.mjs` | Which plain facts are kept from what somebody says, and which never are. |
| `server/voice.mjs` | A reply without a language model, from `public/data/voices/<uid>.json`. |
| `server/brain.mjs` | A reply from Cloudflare Workers AI, inside the day's share of neurons. |
| `server/made.mjs` | Companions people make: what may be chosen, and the voice that comes of it. |
| `server/scenes.mjs` | The guided dates, and which plan opens each. |
| `server/photos.mjs`, `server/shots.mjs`, `server/prompts.mjs`, `server/companions.mjs`, `server/cloudflare.mjs` | Photos. |
| `server/payments.mjs` | Selling plans through Stripe. Off until the owner turns it on. |
| `server/where.mjs` | The states companions are not offered in from 1 January 2027. |
| `server/dev/serve.mjs` | The whole site on this computer, with the database in memory. Never deployed. |

Nothing in `server/` imports a package. It is written against `fetch`, `Request`, `Response` and
Web Crypto, which is why the same files run in Supabase's Deno, in Node for the tests, and inside
the browser suite.

## Try it on this computer

```sh
npm run dev        # http://localhost:5000, pages and server together
```

It starts empty and forgets everything when it stops. Replies are the simple ones. The owner code
is `OWNER-OWNER-OWNER-OWNER`.

---

## The database

Two migrations in `supabase/migrations/`: the tables, then the functions. The rules they keep:

- **Only the server reaches it.** Row level security is on for every table with no policy at all,
  the two roles a browser can use are granted nothing, and every function is revoked from
  everybody but `service_role`. Supabase's publishable key opens nothing here.
- **The server never builds a query.** It calls the functions by name.
- **Anything two requests could race is one function**: spending a message, giving a refund,
  taking today's daily message, applying a payment.
- **A visitor is a random token.** Only its SHA-256 is stored. There is no email and no password.
- **Days are UTC**, because Cloudflare's free allowance resets then.

`tests/database.test.js` runs its checks over the in-memory stand-in on every `npm test`. Load
both files into a Postgres (with the roles `anon`, `authenticated` and `service_role`, and a
`storage.buckets` table) and it runs the same checks on the real thing:

```sh
ZC_PG="-h /tmp/pg -p 5499 -U postgres -d zc" node --test tests/database.test.js
```

### What is kept, and for how long

`public/privacy.html` says this to visitors, and has to be changed with it.

| What | How long |
| --- | --- |
| Conversations, memories, companions they made | Until they delete them. The newest 600 lines with each companion stay. |
| A daily scrambled form of an internet address, to stop one filling the tables | Three days |
| What was used each day | 180 days |
| A visitor who never said anything | 60 days |
| Counts of steps taken, with no words in them | Kept |

`GET /api/daily` does the clearing out. `vercel.json` calls it once a day. Anybody can call it,
and it does nothing if it already ran in the last 20 hours.

---

## Putting it live

The order matters, because the pages say "could not reach the server" until it answers.

1. **The database.** Apply the two files in `supabase/migrations/` in order. Supabase's security
   and performance advisors should then have nothing to say beyond row level security being on
   with no policy, which is the point.
2. **The function.** `supabase/functions/api/index.ts` is a few lines that fetch
   `server/main.mjs` from this repository at one commit. Put a commit that is already on GitHub
   where it says `COMMIT`, and deploy it as `api` with JWT verification off, because visitors
   have a token of ours and not one of Supabase's:

   ```sh
   sed -i "s/COMMIT/$(git rev-parse origin/main)/g" supabase/functions/api/index.ts
   supabase functions deploy api --no-verify-jwt
   git checkout supabase/functions/api/index.ts
   ```

3. **The site.** Push to `main`. Vercel serves the pages and passes `/api/*` on.
4. **Look.** `GET /api/health` says which commit is running, whether replies come from a language
   model (`"chat": "ai"`) or from the written lines (`"simple"`), whether plans are on sale, and
   in `place` whether Vercel's word on where a visitor is reaches the server. If `place` is false
   the rule in `server/where.mjs` is letting everybody through.

A change to `server/` is not live until step 2 is done again. A change to a companion's lines is
live with the pages, though a server already running keeps the lines it has read until it restarts.

### Settings

Typed on Supabase's own page (Edge Functions, then Secrets), never into a chat or a file here.
All are optional. `SUPABASE_URL` and `SUPABASE_SECRET_KEYS` are there already.

| Name | What it turns on |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_TOKEN` | Replies written by a language model, and photos |
| `STRIPE_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLUS`, `STRIPE_PRICE_ACTION`, `STRIPE_TEST_CODE`, `STRIPE_LIVE` | Selling plans: see the top of `server/payments.mjs` |

### The owner's page

`/owner.html` shows where people stop, what makes them look at a plan, the reports and the waiting
list. It opens with a code that works once. Put its hash in the `settings` table; the code itself
is 20 letters and digits, typed with or without dashes:

```sql
insert into public.settings (key, value)
values ('owner_code', jsonb_build_object('hash', encode(sha256(convert_to('owner:' || 'THE20CHARACTERCODE00', 'utf8')), 'hex')));
```

---

## When something runs out

- **The day's AI allowance.** Chat may use 3,000 of the 10,000 neurons and photos 6,000. After
  that every companion answers from their own written lines until 00:00 UTC, and the chat says so.
- **Supabase's free plan** answers 500,000 function calls a month, holds 500 MB, and pauses a
  project with little activity over seven days. It says a few requests a day are typically
  enough, so the one daily call above may not be on its own. It writes to the project's owner a
  week before pausing, and a paused project looks like a server that cannot be reached; resume it
  from the dashboard within 90 days.
- **Vercel's free plan** is for non-commercial use. Move the pages to a paid plan or another host
  before charging anybody.

## Companions

Each is written once, in `public/data/voices/<uid>.json`, and coloured once, in
`seed/portraits.json`. After changing either:

```sh
npm run build:companions     # their pages, the browse page, the front page, the site map
npm run check:companions     # fails if any of those is out of date
node scripts/check-voices.js # the lines are all there, and none says what none may
```

A new face or a new name also needs `scripts/build-portraits.js` and
`scripts/build-share-images.js`, which borrow DiceBear and Playwright from outside the repository.
