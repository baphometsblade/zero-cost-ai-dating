# Deploying

The live site is on Vercel, with the companions' server on Supabase: the next section and
[SERVER.md](SERVER.md). The rest of this page is the matching demo on Firebase's free tier.

Going from demo mode to a real, hosted app with accounts and a shared database. Every step
below stays on the **Spark (free) plan** — no billing account is required at any point, and
nothing in this repo will ask for one.

Budget about fifteen minutes, most of which is waiting for Firestore indexes to build.

---

## Vercel (the live site)

The site is live at **<https://zero-cost-ai-dating.vercel.app/>**. The Vercel project is linked
to this repository, so every push to `main` deploys `public/` there, and every other branch
gets a preview URL of its own. Nothing is built: `vercel.json` names `public/` as the output
directory and the project uses Vercel's "Other" preset. No Firebase project is attached, so
like the Pages copy below the matching demo is in demo mode only, with every visitor getting the
seeded cast in their own browser's `localStorage`. The companions' pages ask `/api/`, which
`vercel.json` passes on to Supabase, and a daily schedule there calls the server's clear-out. To set up the same thing on another Vercel account, import
the repository at vercel.com/new and keep the "Other" preset; `vercel.json` supplies the rest.

Five things to know about it:

- **Vercel does not wait for CI.** It deploys main's tip as soon as it is pushed, whether or
  not CI passes on that commit. The Pages workflow below is the one with a CI gate.
- **The headers come from `vercel.json`.** Vercel never reads `firebase.json`, so
  `vercel.json` carries its own copy of the header set: the `Content-Security-Policy` with
  `frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and the
  `Cache-Control` tiers. `tests/csp-sync.test.js` runs both files' rules against every path
  the site serves and fails if any path would get different headers from the two.
- **There are no clean URLs.** `vercel.json` leaves `cleanUrls` off, so a page is served at
  its file name (`/matches.html`), as on Pages, and `/matches` is a 404. Every link in the app
  already uses the file names, and none of the redirects Firebase Hosting answers `.html`
  requests with happen here. The exception is `/companions/`, whose addresses people share:
  `vercel.json` sends one with the `.html` left off to its page, and sends the links of a 404
  page shown inside that folder back up to the pages they name.
- **Preview deployments are private.** The project uses Vercel's default Standard Protection,
  which puts every URL except the production domain behind a Vercel login, so only members
  of the Vercel team can open a branch's preview or a deployment's own generated URL. On a
  preview, Vercel also injects its toolbar script from `vercel.live`, and the CSP refuses it,
  so the console shows that refusal. That is expected; the production URL does not load the
  toolbar unless it is switched on for production in the project's settings.
- **The free plan is for non-commercial use.** Vercel's terms limit its Hobby plan to
  personal or non-commercial use. A demo fits that; charging for the companions means a paid
  Vercel plan or one of the other hosts.

## GitHub Pages (a second demo) — and why it is not this guide

The repository also publishes itself to GitHub Pages: `.github/workflows/pages.yml` uploads
`public/` once the CI workflow has passed on a push to `main`. CI finishing wakes it, and
its gate job checks that CI passed on main's tip before anything is published. That is what
will serve a [second copy of the demo](https://baphometsblade.github.io/zero-cost-ai-dating/)
once Pages is switched on (below); until then the URL returns 404. That deploy is demo mode only — no
Firebase project is attached, so there are no accounts and no shared database; every visitor
gets the seeded cast in their own browser's `localStorage`.

**Pages has to be switched on once, by hand, before any of that works.** The workflow asks
for the site to be created (`configure-pages` with `enablement: true`), but the token
Actions runs with is not permitted to create one, and the job fails with *"Create Pages site
failed. Error: Resource not accessible by integration"* while the published URL simply 404s.
The fix is one setting in the repository, not a change to any file here:

> **Settings → Pages → Build and deployment → Source → GitHub Actions**

Then run the workflow on `main` (**Actions → pages → Run workflow**). It publishes main's tip
if CI passed on it. Or push to `main`, which deploys once CI passes there. Re-running one of
the old failed runs replays the workflow as it was then, without the CI gate. From that point
the step finds the existing site and the deploy proceeds on its own after every green CI run
on `main`.

Two further Pages constraints are worth knowing because they shaped the code:

- **A project site lives under a subpath** (`/zero-cost-ai-dating/`), not the origin root.
  This is why every link in the app is relative, the manifest's `scope` is `./`, and
  `sw.js` derives its base from its own URL instead of assuming `/`.
- **Pages cannot set HTTP response headers.** The `Content-Security-Policy` that Firebase
  Hosting sends as a header (from `firebase.json`) therefore also ships as a `<meta>` tag in
  every page, and `tests/csp-sync.test.js` fails the suite if the two ever drift. The other
  headers — `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and the
  `Cache-Control` tiers — cannot be expressed as meta tags and exist only on Firebase
  Hosting and on Vercel, which sends them from `vercel.json`. A policy in the markup applies wherever the file is served, your own machine
  included, which is why a browser cannot reach a local emulator without help — section 12.
  Pages sends `max-age=600` on every file instead, so for ten minutes after a deploy a
  returning visitor can mix a page and a script from either side of it; the most the app
  can do there is what `sw.js` does, which is to install a new worker's offline copy from
  the server rather than from that cache, so the copy it installs is one deploy. After that,
  each online visit stores the page it opened and every same-origin file that page loads, as
  its fetches answered them, which within those ten minutes can still be that cache. Only
  those, though: offline, a page not opened since a deploy can run a shared script that a
  visit to another page refreshed.

That second point is the reason the rest of this guide exists: for a real deployment with
accounts, a shared database, and the full header set, Firebase Hosting on the Spark plan is
the recommended host. Everything below is that path.

---

## Before you start

| You need | Notes |
| --- | --- |
| A Google account | Any account can create Firebase projects. |
| Node.js ≥ 20 | Only for the Firebase CLI and the tests. The app itself needs nothing. |
| The Firebase CLI | `npm install -g firebase-tools`, then `firebase login`. |

You do **not** need to run `npm install` in this repo. It has zero dependencies.

---

## 1. Create the project

1. Open the [Firebase console](https://console.firebase.google.com/) → **Add project**.
2. Name it (for example `zero-cost-ai-dating`). The project id it generates is what you will
   use later — write it down.
3. Google Analytics is optional and unnecessary here; skipping it keeps the project simpler.
4. When the project is ready, confirm the plan badge in the sidebar says **Spark**. Do not
   upgrade. Nothing in this app requires Blaze.

---

## 2. Register a web app and copy the config

1. Project overview → the **`</>`** (Web) icon → give the app a nickname.
2. **Do not** tick "Also set up Firebase Hosting" here; the CLI does that in step 6 with the
   `firebase.json` already in this repo.
3. Copy the `firebaseConfig` object it shows you. It looks like:

```js
{
  apiKey: "AIzaSy…",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project",
  storageBucket: "your-project.appspot.com",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:abc123"
}
```

This is **not a secret**. It identifies your project; it authorises nothing. Access control
lives entirely in `firestore.rules`, which is why step 5 matters more than this one.

---

## 3. Enable Authentication

Build → **Authentication** → *Get started*, then under **Sign-in method**:

1. Enable **Email/Password**. Leave "Email link (passwordless sign-in)" off — the app does not
   use it.
2. Enable **Google**. It asks for a public-facing name and a support email; both are required
   by Google, not by this app. If you skip Google sign-in, the button simply stays hidden in
   demo mode and errors politely otherwise — but enabling it takes twenty seconds.
3. Under **Settings → Authorized domains**, confirm `localhost`,
   `your-project.web.app` and `your-project.firebaseapp.com` are listed. Add any custom domain
   you plan to use later, or Google sign-in will fail there with `auth/unauthorized-domain`.

Optional but recommended: **Settings → User actions → Enable email enumeration protection.**
The app's error messages are already written to avoid confirming whether an address exists.

---

## 4. Create the Firestore database

Build → **Firestore Database** → *Create database*.

1. Choose **Production mode**. The permissive test-mode rules expire in 30 days and would be
   replaced by this repo's rules in step 6 anyway.
2. Pick a location close to your users. **This cannot be changed later.**
3. Ignore the "Storage" product entirely. This app never uses it, and `firebase.json`
   deliberately contains no `storage` block — adding one breaks deploys on projects that have
   not enabled it.

---

## 5. Read the rules before you ship them

Open [`firestore.rules`](../firestore.rules). It is the only server-side security this app
has, so it is worth the five minutes.

Everything below is also *executed* — `npm run test:rules` runs the real rules file against
the Firestore emulator, **282 checks** including the attacks each rule exists to stop. If you
change the data model, run it. See [`rules-tests/README.md`](../rules-tests/README.md).
`npm run test:emulator` adds the store suite to the same emulator boot: **409 more checks** that
drive the shipped `public/js/data-store.js` against a real Firestore, which is where the
daily counter's transaction is proven — see [`store-tests/README.md`](../store-tests/README.md).

Those two numbers sat at 129 and 31 for several rounds after the suites had grown past them.
`tests/docs.test.js` only compared the README against `scripts/claims.js`, so a total quoted
anywhere else was free to rot. It now reads every document.

- `users/{uid}` — readable and writable **only by the owner**. Email, birthdate, block lists,
  usage counters and learned affinities never leave the account. Writes are validated: `plan`
  must be `free` or `premium`, `profile.bio` ≤ 500 chars, `profile.interests` ≤ 12,
  `profile.photos` ≤ 6, `preferences.ageMin ≥ 18`, `ageMax ≤ 100`, `ageMin ≤ ageMax`, and
  `uid` / `createdAt` are immutable after creation; `email` may change only to the address on
  the caller's own ID token, which is the correction `auth.js` sends when a stored address is
  stale.
- `discovery/{uid}` — the public projection other users actually see: display name, age (not
  birthdate), bio, interests, personality, ~1 km-rounded coordinates and the mutual filters.
  Readable by any signed-in user while it is discoverable. With "Show me in other people's
  decks" turned off it is readable only by its owner, its matches and the people it liked; a
  report does not count, since anybody can file one. A query that does not ask for
  `discoverable == true` is refused whole. Writable only by the owner, and the key list is
  **closed** (`hasOnly`), so a tampered client cannot smuggle private fields into the readable
  copy. Its `interests` must be slugs from the editor's vocabulary (`ZC.INTEREST_TAGS`): every
  card's interests are copied into the learning map of whoever swipes it, and a stranger's tags
  must not be able to stop that map saving. The app mirrors it automatically on every profile
  save, publishing only vocabulary interests.
- `swipes/{swipeId}` — create only when you are the `from` user, the document id is
  exactly `from_to`, **and** the key list is closed (`hasOnly`). That last part is not
  tidiness: `hasAll` bounds the keys it names and nothing else, so a swipe could be padded
  to Firestore's 1 MiB ceiling, and a swipe is the cheapest write in the project — it needs
  only a signed-in account and a uid, uids are enumerable from `discovery`, and the daily
  limit that would slow it down is enforced in the browser. A Spark project gets 1 GiB.
  `matches`, `messages` and `users/{uid}` are closed for the same reason, and `users/{uid}`
  below its top level as well: `profile`, `preferences`, `learning`, `usage`,
  `profile.personality` and `profile.location` each close their own key list. For a while
  only the top level and `profile.personality` did, so a field such as `profile.padding`
  could carry whatever the 1 MiB ceiling would hold.

  A swipe is readable by the one who made it. When it is a like or a super like, the one it
  is aimed at can read it too; a pass is private to its author. A read of a document that is
  *not there* is allowed only when the id names you as its author, which the client needs
  (every first swipe reads its own unwritten record) and an onlooker must not have: an
  unconditional allowance would answer "has Alice swiped on Bob?" for any pair, from the
  difference between an empty snapshot and a denial. A missing swipe aimed at you is refused
  exactly as a pass is, so a refusal cannot single out a pass, and the store reads that
  refusal on the reciprocal swipe as "no like". Delete your own, whatever it says, or a like
  or super like aimed at you, or one of your own that is already gone: who may delete a
  swipe is exactly who may read it. A pass aimed at you is refused, because the person
  passed on knows its `from_to` id and deleting it would put them back in its author's deck.
  A missing swipe aimed at you is refused too; otherwise the refusal would single out a
  pass. A second rewind of the same card — from a second tab on the same deck, or a retry —
  then deletes nothing and succeeds, as it does in demo mode, instead of coming back
  `permission-denied`. Account deletion purges the likes aimed at the account; a pass aimed
  at it stays with its author, the only account that can read or delete it. If a liker
  rewinds while the purge is deleting their like, the batch is refused and the purge asks
  again once instead of failing. No updates: a rewind deletes the swipe, and the next swipe
  on that card creates it afresh.

  A closed key list bounds how *many* fields a document may have and not how big one may
  be, which is a separate hole and was open in every collection: `createdAt` and its
  siblings were checked as `is string`, so a swipe could still be a megabyte under a name
  that reads like a timestamp. Every stamp is now capped, and the ones that order other
  people's screens — `discovery.lastActiveAt`, a match's `createdAt` and `lastMessageAt`, a
  message's `createdAt` — must be a `toISOString()` stamp no more than a day past the
  server's clock, and a message's `createdAt` no more than a day before it either;
  `matches.unread` may only be keyed by the two participants, with whole-number
  counts a write may set up to a million and a message's `increment(1)` may always raise by one,
  so a count parked at the ceiling cannot stop the other person's messages; an `id` field must
  equal the document id; and
  `discovery/{uid}`'s `location` — which was on its key list with **no validator at
  all**, in the one public collection — is held to a coordinate pair with a short
  label. `personality` was on that same public key list with no validator either,
  three lines from `location`; it outlived the pass that found `location` and every pass
  since, and turned up only when `tests/limits.test.js` began asking mechanically whether
  every key an allowlist admits is one something examines. `reports/{from_about}` had the
  same defect on `id` — in the collection whose entire design is a deterministic id
  bounding the abuse queue. Both are validated now.

  The elements *inside* those lists were the part this document said could not be helped:
  the strings in `profile.photos`, `profile.interests` and `blocked`, and the keys and
  values of `learning.interestAffinity`, on the grounds that the rules language cannot
  iterate a list or a map. It cannot. It does not need to — `join` concatenates a list into
  a string and a string can be measured, which bounds every element at once whatever the
  split between them. That is the property that matters, since the ceiling being defended
  is the document's rather than any one field's. All of them are capped now, in the private
  document and in the public projection both — the projection's `interests` more
  tightly still, since each must be a slug from the editor's vocabulary — and `profile.js`
  caps a photo link at 1024 characters while you paste it so the refusal names the field
  instead of arriving as a `permission-denied` on save. `tests/limits.test.js` keeps those
  two numbers the same number.

  **Firestore evaluates at most 1000 expressions per request**, and this is the file that
  gets close to it. Adding those caps put `userDocOk` over, and going over is not a rule
  returning false: it is an error, so every account creation in the app began failing with
  a flat `permission-denied` naming no field and no line. Measured afterwards, the version
  before them had room for **eleven** more trivial clauses, and nothing had ever looked.
  `rules-tests/specs/08-budget.rules.js` looks now, on every run, at the create, the routine
  update and the email-correcting update of the costliest document the store writes, and
  prints what is left. It used to look only at creating a free account, the write with the
  most room, and so missed that updating the same document as a premium account was already
  over: for an account whose profile filled in every optional field, a location among them,
  the upgrade to premium came back as that flat `permission-denied`, with nothing saying why.
  If you are adding a rule here, read its number first — and know that the costs are not
  where they look: a call such as `stampOk(d.createdAt)` is worth about 2.4 plain clauses
  and the same check inline about 2.2 (the spec measures both and prints them), `in` on a
  map is cheaper than reading a field, and factoring repeated bounds into helpers spends
  the margin rather than saving it.
- `matches/{matchId}` — read and update only if you are one of the two `users`; create only
  with `users.size() == 2`, yourself among them, an id equal to the sorted join, proof the
  other person actually liked you first, **and** that they have not blocked you. That last
  clause is what makes a block durable whatever the likes say. An unmatch now also turns the
  ender's like into a pass, which leaves the other side no like to prove; but a conversation
  ended before that still has both likes under it, and without the clause the other side
  could write the document again and resume it. The rule reads their private `users/{uid}`
  document to check — which a rule may do and no client can. Absent documents are held to
  the id as swipes are, though either of the pair may probe one rather than an author alone,
  for a fact worth hiding rather more: whether two named people have matched.
- `matches/{matchId}/messages/{msgId}` — read and delete by the two people the match id names,
  whether or not the match document is still there, so a match deleted with messages under it
  leaves them to both, and unmatch and account deletion can purge the conversation before the
  match goes and again after; create only as yourself, with 1–1000 characters of text, into a
  match that is still there. Never editable. `data-store.js` relies on this and goes out with
  it, as `npm run deploy` sends both: under the rules before it, unmatch is refused its look
  after the match's delete, and account deletion is refused its first read, the look the next
  item allows, which those rules lacked as well, and stops before it has deleted anything.
- `{path=**}/messages/{msgId}`, a list across every conversation — of the caller's own
  messages and nothing more: the query must ask for `from == you`, and one message is still
  read through the rule above, never through this. Account deletion asks it last, for its
  words under a pair nothing names any longer: the other person may delete the match and both
  likes, or pass on their own, and every other way deletion finds a conversation goes through
  one of those. It needs the collection-group index on `messages.from` that
  `firestore.indexes.json` declares. Until that index is built, account deletion stops with
  `failed-precondition` before it has deleted anything, since it asks that look once first,
  and pressed again once the index is built, it finishes; under the rules before this one, it
  is refused that look and stops the same way.
- `reports/{reportId}` — the abuse queue, id fixed to `from_about` so each account can file
  at most one report per existing user (bounding queue floods and quota burn), and the
  subject must exist: in `discovery`, or as the reporter's match, so a match who deletes
  their projection while still able to message can still be reported. Filing a report opens
  no read of the subject's profile. A report is visible only to its own author, who may
  also delete it — that is what lets account deletion purge everything the account wrote —
  and reads of missing documents deny, so nobody can probe whether a report exists. The
  reported party can never see, edit or retract a report about them. **You review this
  queue yourself** in Firestore → Data → `reports`, or with an admin script; nothing
  triages it for you.
- Everything else: denied.

If you change the data model, change these rules in the same commit. They are not decoration —
they are the reason a client-only app can be shared with strangers at all.

---

## 6. Point the CLI at your project and deploy

From the repo root:

```bash
firebase login
firebase use --add          # pick your project, alias it "default"
```

`firebase use --add` rewrites `.firebaserc` for you; you can also edit it by hand:

```json
{ "projects": { "default": "your-project-id" } }
```

Then:

```bash
npm test                    # 21 suites, 660 checks, no install required
npm run deploy              # firebase deploy --only hosting,firestore
```

That single command uploads `public/`, publishes `firestore.rules`, and creates the indexes
from `firestore.indexes.json`: the composite ones, and the collection-group index on
`messages.from` that account deletion asks for. **Index builds take a few minutes** and the
app will throw `failed-precondition` errors on Discover, and stop account deletion with one,
until they finish — the console's Firestore → Indexes tab shows the progress.

**A deploy reaches returning visitors whole, on the next page they load.** Pages, scripts and
stylesheets are all served `no-cache`, which is not "do not cache": the browser keeps them,
and asks the server before each reuse whether the file has changed. Hosting sends an ETag with
every file and answers that question with a `304` and no body when nothing has, so the cost is
one round trip per file — thirteen for the dashboard, in three waves: the page, then the two
scripts and two stylesheets its head names and loader.js, then the seven scripts loader.js
adds — and no bytes. Back is the exception: a page Back loads again is rebuilt from what the
browser kept, without asking, so with no service worker it can run the page and its own
script from before a deploy beside shared scripts from after it. With the worker in control,
`sw.js` asks the server for that page and for each of its scripts and stylesheets, and
`e2e/specs/07-offline.e2e.js` fails if Back runs an older deck page, deck script, shared
script or stylesheet. Data a page's scripts fetch is not covered: with the header Vercel
gives a file `vercel.json` names none for, Back to the companions' list after a deploy that
changed `data/companions.json` drew the list from the copy the browser kept, beside the new
page and scripts, and asked the server nothing for it. Scripts and stylesheets used to carry
`max-age=3600` against pages that did not, so for an hour after every deploy a returning
visitor ran the previous deploy's scripts against the new pages; the service worker did not
help, because its network-first fetch reads the same HTTP cache. The first deploy carrying
this header still meets copies cached under the old one, which keep their hour — once. The
file names carry no version, so a cache lifetime of any length on them reopens that window;
`e2e/specs/07-offline.e2e.js` deploys a changed script under a returning visitor, with
Hosting's headers, and fails if a reload runs the old one, with a service worker or without.
On Vercel a picture is kept for a year, `immutable`, only when its address carries a version
(`?v=` and the first eight hex digits of the file's SHA-256), and asked about again on every
load (`max-age=0, must-revalidate`) when it does not. The portraits were redrawn once under the
same names, and a visitor who had seen them kept the old faces for that year.
`npm run build:companions` writes the version into every portrait address the pages and
`ZC.util.portraitOf` name; `tests/static.test.js` (j) fails when a picture is kept for a year at
an address without one, or when a version is not the file's. `firebase.json` still gives every
picture and font a year with no such condition, as Hosting cannot match on a query; fonts keep
their year on Vercel too, and a changed font has to ship under a new file name.

Useful narrower commands while iterating:

```bash
firebase deploy --only hosting            # markup, CSS, JS
firebase deploy --only firestore:rules    # rules only, near-instant
firebase deploy --only firestore:indexes  # indexes only
firebase hosting:channel:deploy preview   # a temporary preview URL, free
```

Hosting alone is enough only while `public/js/data-store.js` is unchanged. When it changes,
send the rules and indexes with it (`npm run deploy`): since round 31, account deletion
needs the message rules and the collection-group index on `messages.from` that go with it,
and stops with `permission-denied` under the rules before them, or `failed-precondition`
until the index is built.

---

## 7. Wire the app to your project

The deployed site still boots in demo mode until it has a real config. Two ways to fix that,
and you can use either:

**Option A — from the app, no code change.** Open `https://your-project.web.app/swipe.html`,
where the matching demo starts, and sign in with the demo account → **Settings** → *Connect
your own Firebase project* → paste the config object from step 2 → Save. It is validated,
stored in `localStorage['zc.firebaseConfig']`, and applies on reload. This is per-browser: it
is the right choice for trying things out, and the wrong choice for a site other people will
visit.

**Option B — in the file, for everyone.** Edit `BAKED_CONFIG` in
[`public/js/firebase-config.js`](../public/js/firebase-config.js), replacing the six
placeholder values, then `firebase deploy --only hosting`. Every visitor now gets Firebase
mode.

A stored override always wins over the baked-in values, so if a browser looks stuck in the
wrong mode after option B, clear it with **Reset to demo mode** on that settings panel. The
sign-in page offers the same reset whenever a config saved in this browser is in use, which is
the way out when that config cannot sign anyone in (Settings needs an account).

---

## 8. Verify

1. Open `https://your-project.web.app/swipe.html`. The address without `/swipe.html` is the
   companions, who need [the server](SERVER.md) and cannot chat on Firebase Hosting alone.
2. Open devtools. You should see exactly one line like
   `[zero-cost-ai-dating v1.0.0] Firebase mode — project "your-project"`. If it says
   `Demo mode`, the config did not take — see Troubleshooting.
3. Create an account. In the console, Firestore → Data should now show `users/{uid}` with the
   full document shape from [ARCHITECTURE.md](ARCHITECTURE.md#4-data-model).
4. Complete the profile, then open Discover. On a brand-new project the deck will be empty —
   that is correct, and step 9 explains why.
5. Check that navigating to `/dashboard.html` lands on `/dashboard`. `cleanUrls: true` in
   `firebase.json` makes Hosting redirect the extension away; the in-app links use the `.html`
   form so they also work from a plain local file server.

---

## 9. Seeding: what is and is not possible

**In demo mode**, seeding is automatic. The 32 profiles in `seed/profiles.json` are written to
`localStorage` on first run, with each `lastActiveOffsetHours` converted to a timestamp
relative to *now*, so the cast never looks stale.

**In Firebase mode, there is deliberately no seeding path from the browser** — and that is the
rules doing their job. `firestore.rules` only lets a signed-in user write their own
`users/{uid}` document, so a client cannot bulk-create 32 fictional people. Any of these work
instead:

1. **Just use real accounts.** Sign up a few times (incognito windows, or `+1` addresses on a
   Gmail account) and fill in the profiles. Slow, but it is the honest shape of the product.
2. **Import the seed with admin credentials, outside this repo.** A short script using
   `firebase-admin` and a service-account key bypasses rules by design. That means an
   `npm install` and a downloaded private key, which is why it is not shipped here — keep it in
   a separate throwaway directory and never commit the key. If you go this way, write each
   profile to **both** `users/{uid}` and its public `discovery/{uid}` projection (the app
   normally mirrors the projection itself on every profile save).
3. **Use the console.** Firestore → Data lets you add documents by hand. Fine for two or three
   profiles, painful for thirty.
4. **Temporarily relax the rules.** Possible; also the easiest way to end up with an open
   database. If you do it, do it on a throwaway project, and re-deploy the real rules the
   moment you are done.

For demos and screenshots, demo mode is genuinely the better tool: it is fully featured,
instant, and cannot leak anything.

---

## 10. Optional: a custom domain

Hosting → **Add custom domain**, follow the DNS instructions, and wait for the certificate
(usually under an hour). Then go back to **Authentication → Settings → Authorized domains** and
add the new domain, or Google sign-in will fail on it.

Custom domains and their TLS certificates are included on the Spark plan.

---

## 11. Staying at $0

The Spark plan's relevant free quotas:

| Resource | Free allowance |
| --- | --- |
| Hosting storage | 10 GB |
| Hosting transfer | 360 MB/day |
| Firestore document reads | 50,000/day |
| Firestore writes / deletes | 20,000 / 20,000 per day |
| Firestore stored data | 1 GiB |
| Authentication (email + Google) | Unlimited |

The site is a few hundred kilobytes and a deck load costs roughly one read per candidate, so a
small deployment sits far inside these limits. Writes are the scarcer allowance, and the ones
this app makes are deliberately small: bumping the daily usage counter is a single-field
transaction — one write, not the two it used to cost when it rewrote the whole user document
and re-mirrored the public projection for a field that projection cannot contain.

More importantly: **on Spark, exceeding a quota stops the operation rather than billing
you.** There is no card on file and no way for this
project to generate a charge, because the two products that can — Functions and Storage — are
never enabled.

If you ever do upgrade to Blaze for unrelated reasons, set a budget alert first.

---

## 12. Developing against the emulators in a browser

`npm run test:rules` and `npm run test:emulator` already drive the Firestore emulator, but
from Node, where no Content-Security-Policy applies. Pointing a **browser** at a local
emulator is the case that bites, and it is worth knowing before you lose an afternoon to it.

The usual recipe is two lines after the app is created:

```js
firebase.firestore().useEmulator('127.0.0.1', 8080);
firebase.auth().useEmulator('http://127.0.0.1:9099');
```

Serve `public/` with `npm run serve`, open it, and try to sign up. The page does not move, and
devtools says:

```
Refused to connect to 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=…'
because it violates the following Content Security Policy directive: "connect-src 'self'
https://*.googleapis.com https://identitytoolkit.googleapis.com
https://securetoken.googleapis.com https://firestore.googleapis.com".
```

then the same for Firestore on `http://127.0.0.1:8080/`. Nothing is broken and nothing is
misconfigured.

**Why.** An origin is scheme + host + **port**. The page is served from port 5000 and the
emulator listens on 8080, so those are different origins: `connect-src 'self'` does not reach
the emulator, and none of the `googleapis.com` entries match a loopback address either. The
policy is doing exactly what it was written to do.

**Why there is no server setting to unset.** The policy also ships as a `<meta>` tag in every
page — the GitHub Pages section at the top of this guide explains why it has to — so it
travels with the file. Your local server never sends it; the markup carries it. That is the
trade-off of a policy GitHub Pages can honour at all, and it lands on anyone doing local
emulator development, not only on this repo's test suite.

Two ways through. Neither is a fix, and this guide is not claiming one:

**Relax `connect-src` while you develop — then put it back.** Add the emulator origins to the
meta tag in the pages you are working on:

```html
connect-src 'self' http://127.0.0.1:8080 http://127.0.0.1:9099 https://*.googleapis.com …
```

Sign-up then completes and the console is clean. This is a local edit, never a commit: while
the two copies disagree, `npm test` fails *every page carries exactly one CSP meta equal to
the header minus frame-ancestors* (`tests/csp-sync.test.js`), which is the reminder to revert.
Relaxing the header in `firebase.json` to match brings the copies back into agreement, and
the suite still fails: *connect-src allows only what the three Firebase SDKs the pages load
can contact*, in the same file, holds every source in that directive to a list of the
sources the shipped code actually connects to, each with its reason, and names both
loopback origins as sources nothing in this app connects to. Be clear about what that does
**not** catch — add them to that list as well, copy the relaxed header into `vercel.json`
(which the same file holds to `firebase.json`), and the suite goes quiet again, all 660
checks passing, and the weakened policy deploys to everyone: on Vercel, at the next push to
`main`. Change the meta copy only, and change it back.

**Or stop crossing the origin.** Serve the emulator's paths *from the page's own origin* and
every request is `'self'`, with the shipped policy untouched. That is what the browser suite
does: `startServer` in `e2e/harness.js` takes a `proxy` option that forwards Firestore's
`/v1/` and `/google.firestore.…` paths and Auth's `identitytoolkit`/`securetoken` paths to the
emulators, which is the only reason `e2e/specs/10-firebase.e2e.js` can drive the real Firebase
path in a browser against the pages exactly as they ship. The cost is a dev server that can
proxy, and `npm run serve` is `python3 -m http.server`, which cannot — so this is not a
two-line change to your own workflow. It is, though, the route that never touches the policy.

---

## 13. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Console says `Demo mode` after deploying | The config never took. Check `BAKED_CONFIG` in `firebase-config.js` for leftover `your-…` values, or clear a stale `localStorage['zc.firebaseConfig']` with Settings → *Reset to demo mode*. |
| Sign-in says Firebase refused the apiKey, or that Authentication is not set up | The config's `apiKey` is wrong, or the project has not enabled Authentication (step 3). Fix the config: `BAKED_CONFIG`, or the one saved in Settings. A config saved in this browser can also be removed with *Reset to demo mode* on the sign-in page. |
| `Refused to execute inline …` or `Refused to load …`, naming the Content Security Policy | Usually something added to a page. An inline `<script>` whose hash the policy does not list, or an inline `on…="…"` handler, gives *Refused to execute inline*; a script from a host `script-src` does not list gives *Refused to load the script*. Run `npm test`; `tests/static.test.js` names the page, and the line for anything inline. It reads markup only, so it misses a script a page adds at runtime, and it does not look at a stylesheet's host, although one from a host `style-src` does not list is refused the same way, as *Refused to load the stylesheet*. A `style="…"` attribute is not one of the causes: the shipped `style-src` carries `'unsafe-inline'`, which allows it, although the static check still refuses one. |
| `Refused to connect … Content Security Policy` pointing at `127.0.0.1` | You are aiming a browser at a local emulator. A different port is a different origin, so `connect-src 'self'` does not cover it. Section 12 has both ways round it. |
| `auth/unauthorized-domain` on Google sign-in | Add the domain under Authentication → Settings → Authorized domains. |
| `auth/operation-not-allowed` | The provider is not enabled in the console (step 3). |
| Discover errors with `failed-precondition` and a console link, or account deletion stops with one | An index is still building, or was never deployed: a composite one for Discover, the collection-group one on `messages.from` for account deletion. Run `firebase deploy --only firestore:indexes` and wait, then press *Delete my account* again; a deletion that stopped finishes what it left. |
| `permission-denied` on a write | The rules rejected it. Check the field limits in step 5 — an over-long bio or a 13th interest is the usual culprit. A device clock more than a day fast is another: messages and the activity refresh carry stamps the rules hold to no more than a day past the server's clock, and are refused. A clock more than a day slow has its messages refused too, as does a message that waited more than a day in an open page for a connection; the words go back in the conversation's box. A profile save is tried once more without republishing the activity stamp, and a match the clock cannot date is dated by the like it answers, or by the other person's last visit when that is later, so those two still go through. |
| Everything works locally but not deployed | `npm run serve` bypasses `firebase.json` entirely, so headers and `cleanUrls` only exist in production. Use `firebase hosting:channel:deploy preview` to test the real configuration for free. |
| Rules changes seem to have no effect | Rules deploy separately from hosting: `firebase deploy --only firestore:rules`. |

---

## 14. Rolling back and tearing down

- **Hosting rollback:** Hosting → *Release history* → the ⋮ menu on any previous release →
  *Rollback*. Instant, free, and it does not touch data.
- **Rules rollback:** Firestore → Rules → *History* shows every published version with a
  restore button.
- **Delete everything:** Project settings → General → *Delete project*. Because nothing here
  is billed, an abandoned project simply sits idle — but deleting is tidier.

---

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together, and the
[README](../README.md#limitations) for what this deployment can and cannot enforce.
