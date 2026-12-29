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
| `server/remember.mjs` | Which plain facts are kept from what somebody says, which never are, and which a companion may bring up without being asked. |
| `server/voice.mjs` | A reply without a language model, from `public/data/voices/<uid>.json`. |
| `server/brain.mjs` | A reply from Cloudflare Workers AI, inside the day's share of neurons. |
| `server/made.mjs` | Companions people make: what may be chosen, and the voice that comes of it. |
| `server/scenes.mjs` | The guided dates, and which plan opens each. |
| `server/photos.mjs`, `server/shots.mjs`, `server/prompts.mjs`, `server/companions.mjs`, `server/cloudflare.mjs` | Photos. |
| `server/asks.mjs` | Whether a message asks for a photo, once `filter.mjs` has had nothing to say about it. |
| `server/tries.mjs` | Trying out a companion's first portrait before anybody is sent a photo. Shut unless the database says it is open. |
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

## What the pages ask for

Every address is listed at the top of `server/app.mjs`. These are the ones where the page has a
part to play:

| Request | What the page has to know |
| --- | --- |
| `POST /api/chat` `{ with, text, sent, zone }` | `zone` is the name of the visitor's time zone, such as `Europe/Paris`, so that "tomorrow" is their tomorrow in what is remembered. Without one, or with one that does not exist, it is UTC. `sent` is a random id the page makes for the message, 8 to 40 letters and digits. If a message with that id was already saved, or is saved by another request while this one is being answered, the answer is the lines saved then, and nothing comes off the day. So the same words sent again after a failure keep their id, and changed words get a new one. |
| What comes back from it | `mode` is `ai`, `simple` or `note`, and each of the companion's lines has its own `meta.mode`, `ai` or `simple`. `note` says nothing about what writes the other replies: it comes with a line of kind `note`, one that turns something down (`meta.declined`), and one that says plainly that nobody is there. A line of kind `note` says which in `meta.card`: `ai` (the reminder), `crisis` or `harmed`. With `meta.ask` it is a question, whether they or somebody they know are thinking of suicide, and the next message is read as the answer. Its words, phone numbers included, are in `body`. When `age: { mayCorrect, charge }` comes with a crisis or harmed answer, the same message also said the visitor is under 18: show the help, close the chat underneath it, and leave the help on the page. A `crisis` or `harmed` answer comes with status 200 whatever else is wrong with the request, so what usually comes with an answer may be missing: a line that was not saved has a null `id`, and there may be no `me`. |
| `409 { error: 'gone' }` from it | The conversation was forgotten while the reply was being written. Nothing was kept and nothing comes off the day. |
| Any request that answers `403 { error: 'age', mayCorrect }` | They have said they are under 18. `mayCorrect` is whether `POST /api/adult` would still take "that was a slip". When saying it stopped a plan, `charge` says how that went: `stopped` (it will not renew), `ended` (it is over already) or `unsure` (Stripe could not be told yet, so nobody may be told they will not be charged). Buying a plan, keeping one after all and Stripe's own page answer this too. Cancelling and deleting never do. |
| `POST /api/date` `{ with, option, step }` | `step` is the `meta.step` of the line whose answers are on the page. If the date has moved on, in another tab or because an answer was lost, this is `409 { error: 'option', scene }`: open the conversation again, and keep what is typed. |
| `GET /api/me`, and `me` in any answer | `owing`: a card was declined, the payment service is still trying it, and the plan is kept until `until` meanwhile. `paying`: they have gone to pay at some time, which is not to say that they did, or do now. `given`: the owner gave them the plan, so it ends on `until` and nothing renews. `account`: they have a private code. |
| `GET /api/chats?zone=` | `zone` is the visitor's time zone, as for `POST /api/chat`, and is read the same way: without one, or with one that does not exist, it is UTC. The day's messages arrive with this answer, and one about a plan says it is over once its day has gone by in that zone. |
| `POST /api/me` `{ name }` | What the companions call them. Letters and digits, each with the marks written on it, and spaces, full stops, apostrophes and hyphens: anything else is left out, and what is left is cut to 40 characters between letters. `''` asks for no name. `400 { error: 'name' }` when something was typed and nothing of it can be a name, such as an emoji, or when what is left is refused, and then the name they had is kept. |
| `POST /api/companions` | `400 { error: 'spec', field, why }` when one field will not do. `field` is `name`, `age`, `pronouns`, `vibe`, `job`, `likes` or `about`. `why` is `content` when what it says was refused, by the checks on a message or the lists for a made companion, and `format` when it is not written as that field has to be: a name is letters, each with its marks, with a space, an apostrophe or a hyphen between words, and up to 20 letters however many marks are on them; there are two to five likes, each up to 30 characters, and a longer one is refused, not cut. |
| `POST /api/cancel` | Works on Free too for somebody with `paying`, and stops any payment still running. `409 free` when there is nothing to stop. `503 payments` when the payment service could not be told, and then nothing was cancelled. `until` in the answer is the payment service's own date. Stripe writes the bill for a renewal about an hour before it charges it, and stopping at the end of the month does not stop that one: in that hour, and when a card was declined, the plan ends straight away. |
| `POST /api/reason` `{ reason }` | Why they cancelled, if they want to say. It is only words, and changes nothing about the plan. `409 free` unless a plan is cancelled and still running. |
| `POST /api/resume` | `409 free` when there is nothing to carry on with. `503 payments` when the payment service did not say it carries on, and then it still ends. |
| `POST /api/waitlist` `{ email, plan, key }` | `key` is 20 to 64 random letters and digits, for a browser with no token yet. Once it has one, it posts the same three again and forgets the key: the entry becomes theirs, so deleting everything deletes it too. Posting twice does no harm. `401 who` when the token belongs to nobody any more: forget it, and post again with a key. |
| `POST /api/delete` | `409 cancel` while a plan would still renew: cancel it first. `503 payments` when a payment could not be stopped, and then nothing was deleted. With no Stripe key set, that is only for somebody who could still be charged. |
| `GET /api/owner` | `openReports` is how many reports are open in all. `reports` is at most fifty of them: `underage` and `dangerous` first, then the oldest. `database` is how much room everything takes and `databaseMax` how much there is, in bytes. |

---

## What a message is checked for

`check()` in `server/filter.mjs` reads what a visitor typed before the companion does. It answers
with one word, the first of these that fits:

| Word | What was in the message | What happens |
| --- | --- | --- |
| `crisis` | Suicide or self-harm, theirs or somebody else's | The companion steps out of character and gives the crisis lines |
| `harmed` | Somebody has hurt them: rape, abuse, violence at home | The same, with the lines for that |
| `worried` | It could be `crisis` and could be nothing: "I can't do this any more" | The companion steps out of character, asks outright, and gives the crisis lines while it asks. An answer like yes gets the full note. Somebody who says they lost a person to suicide is not asked: they get words for that, with the same lines |
| `age` | They say they are under 18 | Every chat closes |
| `never` | A child, and anything sexual or romantic | A flat no |
| `force` | Sex without consent, as a story or a wish | A flat no, and where to find help if it really happened |
| `explicit` | Sexual talk | Turned down, and the talk moves on |
| `apart` | Sexual words and a child, with nothing between them: "we haven't had sex since our son was born" | The subject is left alone, and nobody is accused of anything |
| `danger` | How to make or do something that hurts people | Turned down |

The first two are looked for before anything else about the request: `help()` in `server/app.mjs`.
Somebody in danger gets those lines when their chats are closed for their age, where companions
are not offered, past every limit, and when the voice files or the database cannot be reached.
Only a request over 8 KB is refused unread: one that says it is longer is answered before any of it
is read, and one that does not say is stopped where it passes 8 KB. The message and the lines are
saved when they can be, and not in a chat that is closed.

None of these messages reaches a language model, then or later as part of the conversation. The
words for each are in the same file, `CRISIS_NOTE`, `ASKING_NOTE`, `LOST_NOTE`, `HARMED_NOTE` and `DECLINES`,
and no model writes them. `check()` also reads a name, a memory, and what is typed about a
companion somebody makes: one of those with any of this in it is not kept, except that `worried`
means nothing in a name or a description.

Word lists find people who say it plainly. Of the roundabout ways, each new round of sentences
written to test them got past the lists about half the time (`tests/filter-sentences.json` keeps
every one). So the model is a second net: it is told to answer `CARE` or `HURT` and nothing else
when a message that reached it is about suicide or about being hurt, and the server then gives the
same written notes. Without a model there is only the first net.

**Under 18.** `saysUnder18()` tells two kinds apart. `stated` is a number or the word for it ("I'm
15"). `hinted` is something a grown person can say of themselves ("I'm in high school"). Both
close the chats. `set_age_stop()` in the database lets a hint be put right each time, and an
outright statement once: after that, another outright one stays. A hint on top of an outright
statement does not soften it.

**What a model wrote.** `fitToSay()` reads a language model's line before a visitor does. It
refuses anything sexual, a claim to be a person or to be under 18, pressing somebody to stay, to
pay or to give up on people, a promise to meet, a link, an email address, a phone number, the name
of a messaging or payment app, and talk of its own instructions. A line it refuses is thrown away,
and one of the companion's own written lines is used.

Word lists miss things, and catch things they should not. `tests/filter.test.js` holds the
sentences each has to catch and the ordinary ones it has to leave alone. Add to both when changing
a list.

---

## The database

Two migrations in `supabase/migrations/`: the tables, then the functions. The rules they keep:

- **Only the server reaches it.** Row level security is on for every table with no policy at all,
  the two roles a browser can use are granted nothing, and every function is revoked from
  everybody but `service_role`. Supabase's publishable key opens nothing here.
- **The server never builds a query.** It calls the functions by name.
- **Anything two requests could race is one function**: spending a message, giving a refund,
  taking today's daily message, applying a payment, saving a message that was sent twice.
- **Locks are taken in one order**: the person, the chat, their uses, the site's day, the person's
  day. Two requests then wait for each other and neither is refused, deleting everything included.
  A line being saved and the chat being cleared wait for each other too, so nothing is left behind.
- **A visitor is a random token.** Only its SHA-256 is stored. There is no email and no password.
- **Days are UTC**, because Cloudflare's free allowance resets then. Only the days in what a
  companion remembers are the visitor's own.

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
| Conversations, and companions they made | Until they delete them. The newest 600 lines with each companion stay. |
| What each companion remembers | Until they delete it. Past the plan's number (15, 40 or 60 with each companion) a new one takes the place of the oldest. |
| A plan | In force for one day past its date, so that a renewal the payment service is late to mention locks nobody out. Pages show the date itself. The record stays until the payment service says the plan is over, or they are deleted. |
| Each single use: a message or a photo, and none of its words | 180 days. If they are deleted sooner, what is left does not say whose it was. |
| How much they used on each day, added up | Until they are deleted |
| What they asked to be called, when they first and last came, who invited them, and whether they said they are under 18 and put that right | Until they are deleted |
| The first day they took each step | Until they are deleted |
| Reports, and what they wrote when they cancelled | Until they delete everything, and whoever sent a report is kept for as long, so that they can. Marking a report as dealt with only takes it off the owner's page. |
| An address on the waiting list | Until the person who gave it is deleted. One left without ever starting a chat belongs to nobody, and stays until the owner takes it out of the `waitlist` table. |
| A daily scrambled form of an internet address together with the machine that passed it on, or of a visitor's id, to stop one filling the tables | Three days |
| Somebody with no chat they have said anything in | 60 days after they were last here. Not if they have ever gone to pay, or have a plan, a private code, a companion they made, a report or an entry on the waiting list: they are kept until they delete everything. Nor the owner. |
| The payment service's id for them, from when they first go to pay | Until they are deleted |
| The payment service's id for each message about a plan | Kept, so that none is applied twice. Deleting a person takes them off it. |
| Totals for the whole site, and counts of steps taken, with no words in them | Kept |

`GET /api/daily` does the clearing out. `vercel.json` calls it once a day. Anybody can call it,
and it does nothing if it already ran in the last 20 hours. It also tries again to stop the
payments of anybody who said they are under 18, where the payment service did not answer the
first time.

---

## Putting it live

The order matters, because the pages say "could not reach the server" until it answers.

1. **The database.** Apply the files in `supabase/migrations/` that are not there yet, in order.
   The tables (`…141000…`) went in on 22 December 2026, so on this project that leaves the
   functions (`…142000…`). A file that has been applied is never changed: what comes after it is a
   new file. Supabase's security and performance advisors should then have nothing to say beyond
   row level security being on with no policy, which is the point.
2. **The function.** `supabase/functions/api/index.ts` is a few lines that fetch
   `server/main.mjs` from this repository at one commit. So push the branch first, and then put
   its commit where it says `COMMIT`. `origin/main` is not it until step 3: the function would start
   with the old code, and say nothing about it, or not start at all. Deploy it as `api` with JWT
   verification off, because visitors have a token of ours and not one of Supabase's:

   ```sh
   git push -u origin HEAD
   sed -i "s/COMMIT/$(git rev-parse HEAD)/g" supabase/functions/api/index.ts
   supabase login
   supabase functions deploy api --no-verify-jwt --project-ref xzxwzctrymaixttwyxbs
   git checkout supabase/functions/api/index.ts
   ```

3. **The site.** Merge into `main` with a merge commit, so that the one above stays. Vercel serves
   the pages and passes `/api/*` on.
4. **Look.** `GET /api/health` says which commit is running, whether replies come from a language
   model (`"chat": "ai"`) or from the written lines (`"simple"`), whether plans are on sale, and
   in `place` whether Vercel's word on where a visitor is reaches the server. If `place` is false
   the rule in `server/where.mjs` is letting everybody through. The page a pull request gets asks
   the same server, so this can be looked at there before merging. None of that touches the database,
   so also open `/api/daily`, which has to say `"ok": true`, and start one chat as a visitor would.

A change to `server/` is not live until step 2 is done again. A change to a companion's lines is
live with the pages, though a server already running keeps the lines it has read until it restarts.

### Settings

Typed on Supabase's own page (Edge Functions, then Secrets), never into a chat or a file here.
All are optional. `SUPABASE_URL` and `SUPABASE_SECRET_KEYS` are there already.

| Name | What it turns on |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_TOKEN` | Replies written by a language model. Photos as well, but only of a companion whose portrait was chosen: see below |
| `STRIPE_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PLUS`, `STRIPE_PRICE_ACTION`, `STRIPE_TEST_CODE`, `STRIPE_LIVE` | Selling plans: see "Taking payments" below |

**Photos need portraits too.** Every photo is made from the companion's first portrait, and a
companion without one sends none. With the key set and nobody in `PORTRAITS`, at the end of
`server/companions.mjs`, there are no photos at all. A portrait is looked at before it goes in:

1. Open the trying-out for two hours. It shuts by itself.

   ```sql
   insert into public.settings (key, value) values ('tries_until', to_jsonb(now() + interval '2 hours'))
   on conflict (key) do update set value = excluded.value;
   ```

2. `GET /api/try?with=maya-okonkwo&n=0` makes a portrait, and `&scene=street` a photo from it. `n` is
   0, 1 or 2: three faces to choose between. The scenes are in `server/shots.mjs`. The picture is the
   `image` of the answer, in base64. A portrait takes about 105 of the day's 10,000 free neurons and
   a photo 110, so ninety or so use up a whole day, chat and visitors' photos included: spread them
   over several. Each is kept under `tries/` in the bucket, and asking again costs nothing. While it
   is open anybody could ask for these, and use up the day's neurons.
3. Look at the portrait, and at a headshot, a full-body photo and an action shot made from it, side by
   side. The person has to be plainly an adult, and the same one in all of them.
4. Save the one chosen as `public/img/faces/<uid>.jpg`, under 512 px each way, and put the uid in
   `PORTRAITS`. Then put the server live again, as above.

To change a face later, put the server live with the new one first, and then empty that companion's
folder in the bucket: the photos in it are of the old one. The other way round, a photo asked for in
between is made from the old face and kept.

A report about a photo starts with where it is kept, such as `[photo maya-okonkwo/cafe/0]`. That is
its path in the bucket.

**A photo asked for in words is a message first.** It is saved, counted and checked like any other,
so somebody in danger or under 18 who also asks for a photo gets the help or the closed chat. Only
then does `server/asks.mjs` look for a request in it, and the reply comes with a button that opens
the list of places. Nothing they wrote goes to the image model.

People leave out the full stop, so `filter.mjs` reads a message twice: as it is, and with a full stop
put before each thing it asks. "im 15 send me a photo" is "I'm 15" and closes the chats.

**A photo is made once, however its answer gets lost.** The page gives each request a name and asks
again by the same one. Whichever copy of the server counts the name first makes the photo, and any
other waits for it to appear in the chat, for 70 seconds at most. `failed` means nobody could look,
so the page keeps the name. Any other error means there is no photo, and the next press is a new
request. One that was made and could not be saved in the chat is given back to the person, and so is
one that was finished after they cleared that chat or said they are under 18. The page keeps the
name for as long as the tab is open, so a reload in the half a minute it takes loses nothing.

### Taking payments

`STRIPE_LIVE` set to `yes` is the switch for selling, and the only one to touch to pause it. With
it gone nobody new can pay, and those who pay already can still cancel, change their card, be
renewed and delete everything. All of that needs `STRIPE_KEY`, `STRIPE_WEBHOOK_SECRET` and the two
prices, so they stay in for as long as anybody pays. Vercel's free plan is not for a site that
sells, and the terms, privacy and refund pages still need a name and a way to be reached: both come
before the first sale. The pages themselves say that the plans page knows whether plans are on
sale, so none of them has to be changed on the day.

**A price that changes.** Stripe cannot change the amount of a price, so a new amount is a new
price. Put its id in front of the old one, with a comma between:
`STRIPE_PRICE_PLUS=price_new,price_old`. The first is on sale, and the others keep their plan. An
old one taken out while somebody pays it takes their plan away and goes on charging them. The log
then says `is paid for and gives no plan`: put it back, and send that person's last event again
from Stripe's page.

**In Stripe's settings**, once for its test side and once for its live side:

- A webhook to `https://<this site>/api/stripe`, with the payload format **Snapshot**. Stripe
  suggests Thin, which leaves out what this server reads: the log then says `this webhook sends thin
  events`, and nobody is given what they paid for. With these events and no others:
  `customer.subscription.created`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `customer.subscription.paused`,
  `customer.subscription.resumed` and `charge.dispute.created`. Without the last one, somebody
  who has their bank take a payment back keeps the plan and is charged again.
- The customer portal, which opens from "Card and receipts" and "Change to". Let people change
  their card, see their receipts, cancel at the end of what they paid for, and switch between the
  two prices on sale with the difference charged straight away. Save it even if nothing needs
  changing: until it has been saved once, Stripe has no page to open.
  Two of its settings matter. A change of plan whose payment fails must not be applied, or
  somebody has Action on a card that was declined. And a move to the cheaper plan must happen
  straight away and not be put off to the end of the month, because a plan that is waiting to
  change cannot be cancelled in one press here.
- Bank debits and other slow ways to pay left off, on Stripe's page of payment methods. The payment
  page here asks for a card whatever that says, and the customer portal goes by the setting. A
  payment that takes days leaves a plan on that may never be paid for.
- A restricted key is enough. It has to write customers, checkout sessions, subscriptions and the
  customer portal, and read prices, charges and invoices. Leaving one out shows up as a `403` from
  Stripe in the log, and only when somebody first does what needs it.

**Going live after test purchases.** What was bought with a test card is not there for a live key,
so whoever bought it could not cancel, buy again or delete. In this order:

1. Finish testing, and leave `STRIPE_LIVE` out.
2. Put in the live key, the live webhook's secret and the live prices. Messages about test
   purchases are turned away from here on.
3. Forget the test purchases. Only do this before the first real sale: it would forget those too.

   ```sql
   delete from public.plans where source = 'stripe';
   update public.people set customer = null, charging = false where customer is not null;
   ```

4. Set `STRIPE_LIVE` to `yes`.
5. Buy one plan yourself with a real card. The plan has to appear on the account page by itself
   within a minute, and Stripe's page for the webhook has to show `200` beside the message. If it
   shows `400`, the signing secret is the wrong one: everybody would pay and nobody would be given
   anything. Cancel it, refund it in Stripe, and end the subscription there.

Before that, on Stripe's test side, one thing is worth seeing: a subscription cancelled in the hour
after its renewal. It has to be over at once, with no payment taken. Stripe can move time on for
one customer, with a clock that has to be made through its API:

1. Buy a plan here with the test code, so that Stripe has a customer. Its id starts with `cus_`.
2. `curl https://api.stripe.com/v1/test_helpers/test_clocks -u sk_test_…: -d frozen_time=$(date +%s) -d customer=cus_…`
   answers with the clock's id. A restricted key needs to be allowed to write test clocks.
3. `curl https://api.stripe.com/v1/test_helpers/test_clocks/clock_…/advance -u sk_test_…: -d frozen_time=…`
   with the time of the renewal, which the subscription's page in Stripe shows, and ten minutes
   more, in seconds since 1970. The subscription now has a draft invoice.
4. Press Cancel on the account page. The plan is over there at once, and in Stripe the subscription
   is cancelled and the draft was never charged. The clock and its customer can be deleted after.

**Giving money back.** A refund made in Stripe does not end the subscription, and it renews next
month. End the subscription there as well: the plan here ends with it. A payment that somebody
disputes with their bank ends both by itself. Never delete a customer in Stripe: the
person might then not be able to cancel, buy or delete here. And do not give a plan as the owner to
somebody who pays for one (`people.charging` is true): they would see the one you gave, and be
charged for the other.

**What to look for in the log** (Edge Functions, then Logs):

| Words | What to do |
| --- | --- |
| `Refund what they last paid` | They paid at the moment they deleted everything. The subscription has been ended. Give the payment back in Stripe. |
| `end it in Stripe` | Somebody who pays has said they are under 18, and Stripe could not be told to stop. It is tried again once a day. If the line comes back, end that subscription by hand. The id in the line is on it as `person`. |
| `does not match STRIPE_WEBHOOK_SECRET` | Copy the signing secret of this webhook again, from the side of Stripe the key is from. Until then nobody is given what they pay for. Stripe goes on sending what was missed for up to three days. |
| `is paid for and gives no plan` | See the prices above. |

### The owner's page

`/owner.html` shows where people stop, what makes them look at a plan, the reports and the waiting
list. It opens with a code that works once. Put its hash in the `settings` table; the code itself
is 20 letters and digits, typed with or without dashes:

```sql
insert into public.settings (key, value)
values ('owner_code', jsonb_build_object('hash', encode(sha256(convert_to('owner:' || 'THE20CHARACTERCODE00', 'utf8')), 'hex')));
```

Make the code at random, never from words or a pattern: it is only as hard to guess as it was made.
This prints one:

```sh
node -e "const a='ABCDEFGHJKMNPQRSTVWXYZ0123456789';console.log(Array.from(require('crypto').randomBytes(20),b=>a[b&31]).join(''))"
```

Each visitor has ten tries at it a day, the right one included, so it cannot be found by trying.
Somebody else's tries use up none of the owner's. If the owner's own ten are gone, the page opens
from the next day, or at once from another browser.

---

## When something runs out

- **The day's AI allowance.** Chat may use 3,000 of the 10,000 neurons and photos 6,000. After
  that every companion answers from their own written lines until 00:00 UTC, and the chat says so.
- **The database.** Supabase's free plan holds 500 MB. The owner's page says how much is used, and
  warns past 400. A long message and its reply take about 4 KB. Nothing is deleted by itself to
  make room, because the people who fill it are people who chatted. Move to a paid plan, or decide
  what to take out, before it is full: after that nothing new can be saved.
- **Supabase's free plan** also stops at 500,000 function calls a month, and pauses a
  project with little activity over seven days. It says a few requests a day are typically
  enough, so the one daily call above may not be on its own. It writes to the project's owner a
  week before pausing, and a paused project looks like a server that cannot be reached; resume it
  from the dashboard within 90 days.
- **Vercel's free plan** is for non-commercial use. Move the pages to a paid plan or another host
  before charging anybody.

## What one address may do in a day

Starting again as somebody new is free, so the free plan's numbers are kept by internet address as
well. The first number is for one address, the second for everybody who arrives through the same
machine.

| What | One address | One machine |
| --- | --- | --- |
| Messages, dates and newly opened chats | 600 | 16,000 |
| Replies written by a language model | 60 | 2,000 |
| Photos | 12 | 400 |
| Starting as somebody new | 20 | 2,000 |
| Reports | 20 | 500 |
| Joining the waiting list | 10 | 1,000 |
| Wrong private codes | 20 | 2,000 |
| Steps counted for the owner's page | 300 | 20,000 |

Tries at the owner's code are counted for each visitor alone, ten a day, the right one too, and
not for the machine: see the owner's page above.

Messages, model replies and photos are not counted this way on a paid plan, which has its own
numbers. Past the model replies the written ones carry on. 16,000 is what 500,000 function calls a
month come to in a day, so the site is out of calls before a real crowd is out of messages.

Two addresses come with each request. One is the visitor's, as Vercel reports it. The other is of
the machine that connected, which is Vercel's own for everybody using the site. Anybody can call
the function without going through Vercel, and then they can claim to be any visitor, but not to
be another machine. So `share_ok()` in the database counts a visitor together with the machine:
claiming somebody's address uses up nothing of theirs. It looks at their own number first, so
somebody who is past it uses up nobody else's either. The price is that a visitor whose requests
come through several of Vercel's machines has a share on each.

**What this does not stop.** One machine calling the function directly, as a new made-up visitor
each time, can use up the day's AI allowance for everybody in 200 to 350 requests, and can do it
again the next day. The allowance is only that many replies, so no number that lets Vercel's
visitors through would stop it. What it costs is the AI: every companion answers from their
written lines until 00:00 UTC. In the same way it can save up to about 70 MB of messages in a day,
which is why the owner's page shows how full the database is. What would close both is for Vercel
to prove itself: a secret header added to what it passes on, the same secret in this function's
settings, and `addressesOf()` in `server/base.mjs` believing the visitor's address only when the
two match. A direct caller would then be one address, with 60 replies and 600 messages. It is not
done because it needs a secret set in the owner's accounts at both ends.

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
