# Zero Cost AI Dating

Two things share this repository, this design and this address,
**<https://zero-cost-ai-dating.vercel.app/>**:

- **The companions**, at the front door. 31 AI characters, each with a job, opinions and a memory
  for what you tell them, to chat with, go on guided dates with, or make one of your own. None of
  them is a real person, and every page says so. They need a small server, which runs on free
  plans: [docs/SERVER.md](docs/SERVER.md) explains it.
- **The matching demo**, at [`/swipe.html`](https://zero-cost-ai-dating.vercel.app/swipe.html): a
  Tinder-style dating app that explains itself, with made-up profiles. It needs no server at all,
  and **everything below down to [Tests](#tests) is about it** unless it says otherwise.

## The companions

| Page | What it does |
| --- | --- |
| **Front page** (`index.html`) | Whoever is talking, already saying hello. Write back and the chat has started. |
| **Companions** (`companions.html`, `companions/<uid>.html`) | All 31, by mood or by a word; and a page each, whole without JavaScript, for search engines and shared links. |
| **Chat** (`chat.html`) | One tap to start, no sign-up. What each companion remembers, which you can change or remove. The day's messages left. Guided dates, reading aloud, photos, reporting a message. |
| **Create** (`create.html`) | A companion of your own: name, age from 21 up, a way of talking, interests. |
| **Account** (`account.html`) | The plan and stopping it, a private code that opens the same chats on another device, an invitation, a copy of everything, and deleting everything. |
| **Plans** (`plans.html`) | What Free, Plus and Action come with. Nothing is on sale until the owner turns payments on. |
| **Terms, Privacy, Refunds, Safety** (`terms.html`, `privacy.html`, `refunds.html`, `safety.html`) | What is kept, what it costs to leave, and where to find a real person to talk to. |
| **Owner** (`owner.html`) | Where people stop, what makes them look at a plan, reports, and the waiting list. |

Each companion has about 300 lines written for them and nobody else in `public/data/voices/`, and
that is what answers until the owner adds a free Cloudflare key; after that a language model does,
and the written lines take over when the day's free allowance is gone. The chat says which of the
two is talking. Plans, allowances and memories are decided on the server, never in the page.

`npm run dev` runs all of it on your own computer, with nothing to install.

---

## The matching demo

**Dating that actually explains itself.**

A Tinder-style dating app where the matching is done by a real, inspectable ranking engine
that runs **on your device** — no model API, no inference bill, no data leaving the browser
to be scored. Every card in the deck arrives with a compatibility number *and* the reasons
behind it: which interests you share, how your personalities line up, how far away they are,
which words your two bios have in common.

It is built to run on Firebase's **free Spark plan forever**: static hosting, Firestore, and
Authentication. No Cloud Functions, no Cloud Storage, no server of any kind. And if you have
no Firebase project at all, it still runs — the whole app falls back to `localStorage` with a
bundled cast of 32 profiles, so you can try it in about thirty seconds.

**The hosted copy** is at **<https://zero-cost-ai-dating.vercel.app/swipe.html>**, which Vercel
deploys from `main` on every push ([docs/DEPLOY.md](docs/DEPLOY.md#vercel-the-live-site) explains
the setup). It is exactly that demo mode, so everything you do in it stays in your own browser's
`localStorage`: no account, no server, nothing uploaded anywhere. A second copy is set up to
publish to **<https://baphometsblade.github.io/zero-cost-ai-dating/>** by
[`.github/workflows/pages.yml`](.github/workflows/pages.yml), once CI has passed on the commit.
*(That one is not live yet. GitHub Pages has to be switched on once for the repository before
the first deploy can land, and until then the URL returns 404.
[docs/DEPLOY.md](docs/DEPLOY.md#github-pages-a-second-demo--and-why-it-is-not-this-guide)
has the one setting. Pages cannot reach the companions' server, so only the matching demo works
there.)*

---

## Why "explainable" is the whole point

Most dating apps show you a person and a silence. This one shows you a person and its
reasoning:

> **78** match
> ✨ You both love Hiking, Live music and Cooking
> 🧭 Very similar outlook — you match closely on warmth and openness
> 📍 Just 12 km away

Those lines are not decoration. They are generated from the same numbers that produced the
score, by the same function, in the same pass. If the engine cannot justify a match, it does
not claim one. The scoring code is roughly 1,250 lines of pure functions in
[`public/js/matching-engine.js`](public/js/matching-engine.js) — you can read the entire
thing, and its test suite asserts the behaviour rather than trusting it.

---

## Run it in 30 seconds

Locally, with nothing installed:

```bash
git clone https://github.com/<you>/zero-cost-ai-dating.git
cd zero-cost-ai-dating
npm run serve            # static server on http://localhost:5000
```

Then open <http://localhost:5000/swipe.html> and click **“Try the demo — no signup.”**

There is nothing to install. The project has **zero runtime dependencies and zero dev
dependencies** — `npm install` is not part of the workflow, and `npm run serve` is just
`python3 -m http.server 5000 --directory public`. Any static file server works just as well;
`public/` is the whole site. For the companions as well, use `npm run dev` instead, which needs
only Node.

With no Firebase config present the app boots in **demo mode**: 32 seeded profiles across
eleven US cities, a real swipe deck, real matching, real matches and chat — all persisted in
`localStorage`. Sign-up, sign-in, likes, limits, premium gating and the "who liked you" list
all work. Nothing is sent anywhere.

---

## What you get

| Screen | What it does |
| --- | --- |
| **Landing** (`swipe.html`) | The pitch, a feature grid, a 3-step explainer, an FAQ, and a one-click demo entry. |
| **Auth** (`auth.html`) | Email/password sign-in and sign-up with inline validation and a password strength meter, Google sign-in when Firebase is live, password reset, demo account entry. |
| **Discover** (`dashboard.html`) | The deck. Pointer-driven swiping with rotation, stamps and velocity commit — plus a complete keyboard equivalent (`←` pass, `→` like, `↑` super like, `z` rewind, `i` details, `?` shortcuts). Compatibility ring, up to three reasons per card, daily limits with a countdown, match celebration with generated icebreakers. |
| **Profile** (`profile.html`) | Bio with counter, 48 interest chips grouped by category, five personality sliders, 18+ birthdate guard, city picker or `navigator.geolocation`, up to six photo URLs, a live preview of your own card, and a completeness meter. |
| **Matches** (`matches.html`) | New-matches strip, conversation list with unread dots, live chat with day separators, icebreaker suggestions on empty threads, report/unmatch/block, and the premium "who liked you" list. |
| **Settings** (`settings.html`) | Discovery preferences, theme, notifications, **connect your own Firebase project** (paste a config, no code edits), viewing and retracting the reports you have filed, data export, demo reset, account deletion. |
| **Plans** (`subscription.html`) | An honest, non-deceptive plan comparison. Premium is a **local simulation** — see [Limitations](#limitations). |

Everything is mobile-first, works in light and dark, respects `prefers-reduced-motion`, and
is fully operable from the keyboard. Two things the eye gets from styling alone are put into
words for a screen reader. Every glyph the stylesheets draw carries alternative text:
*Included:* and *Not included:* in front of each plan row, where the tick or the cross is the
only thing that tells them apart, and nothing at all for decoration. And each conversation row
is named by what it shows, its last message included, with only the unread count and what the
stamp means added. On a phone, an open conversation takes the screen between the header and
the tab bar and opens at its newest message, with the composer in view; on a wider screen the
page fills the window beside the list, so the composer is in view there too.

The app is also an installable PWA: a manifest plus a network-first service worker make it
launchable from the home screen, and demo mode keeps working with no connection at all —
fitting, for an app whose matching never leaves the device.

---

## How the matching engine works

No network calls, no model weights, no randomness. Given the same two profiles and the same
`now`, it returns the same score forever.

### 1. Build a corpus

Every visible bio is tokenised — Latin-script words only (modifier letters such as the ʻokina
of Hawaiʻi stay inside their word), lowercased, diacritics stripped, the letters NFD cannot
split folded (`ø→o`, `æ→ae`, `ß→ss`, `ł→l` and seven more), split on non-alphanumerics,
stopwords removed, lightly stemmed (`ies→y`, `sses→ss`, trailing `s`, `ing`/`ed`) — and an
inverse document frequency table is built: `idf = ln((docCount + 1) / (df + 1)) + 1`. This is
classic TF‑IDF, which is exactly the right tool here: it is cheap, it is deterministic, and it
naturally down-weights the words every dating bio contains.

### 2. Apply hard filters

Cheap, absolute, and evaluated in order — first hit wins and the candidate is dropped:

`self` → `blocked` → `swiped` → `not-discoverable` → `incomplete` → `gender` → `age` → `distance`

Gender and age are **mutual**: they have to want your gender *and* you have to want theirs;
you must be in their age range *and* they in yours. A missing location never hard-fails — it
scores neutrally instead of quietly deleting people who have not set one.

### 3. Score seven components, each 0–1

| Component | Weight | How it is computed |
| --- | ---: | --- |
| `interests` | **0.28** | Weighted Jaccard over interest slugs plus a category bonus: `0.75 × (\|A∩B\| / \|A∪B\|) + 0.25 × catBonus` |
| `personality` | **0.22** | Five axes, weighted. Openness, warmth and reliability reward similarity; social energy tolerates a 25-point gap; emotional steadiness rewards both similarity *and* height |
| `bio` | **0.16** | Cosine similarity of the two TF‑IDF vectors |
| `distance` | **0.14** | `1 − (km / cap)^1.5`, where `cap = min(yourMax, theirMax, 500)` |
| `age` | **0.08** | `1 − min(1, \|Δyears\| / 20)` |
| `affinity` | **0.07** | Learned taste: the mean affinity you have shown toward this candidate's tags |
| `activity` | **0.05** | `1 / (1 + daysSinceActive / 7)`; 0.3 when the stamp is missing, unreadable or more than a day in the future |

`score = 100 × Σ(weight × component)`, rounded to one decimal.

The `affinity` term is premium-only (adaptive weighting). When it is off, the engine does not
score it as `0` — it **drops the term and renormalises the remaining weights to sum to 1**, so
a free-plan user is never silently penalised for not having the feature.

### 4. A worked example

Ada (31, Portland) is looking at Bo (34, Vancouver WA). Ada is on the free plan, so `affinity`
is dropped and the other six weights are rescaled by `1 / 0.93`.

```
                component    weight    contribution
interests         0.446       0.3011      0.1344     3 shared of 7, 4 shared categories
bio               0.134       0.1720      0.0230     shared tokens: "cook", "record"
personality       0.931       0.2366      0.2202     warmth 0.96, openness 0.92
distance          0.911       0.1505      0.1371     12.0 km, cap 60 km
age               0.850       0.0860      0.0731     3 years apart
activity          0.903       0.0538      0.0486     last seen 18 hours ago
                                        ────────
                                          0.6364  ->  63.6
```

On Bo's card, the deck turns that into a score ring and three reasons:

```
64 match
🧭 Very similar outlook — you match closely on warmth and openness
📍 Just 12 km away
✨ You both love Hiking, Live music and Cooking
```

The ring rounds the score; the exact 63.6 and its band, *Good match*, are in the details
sheet that `i` opens. So is a fourth reason, 🎂 *Only 3 years apart*: the engine returns up
to four, strongest first (`MAX_REASONS`), and the card prints three (`CARD_REASONS` in
`public/js/dashboard.js`). A fifth qualified as well — ⚡ *Active today*, for somebody seen
18 hours ago — and is the one the engine's cap drops, its 0.0486 being the smallest
contribution of the five. (The *📍 12 km away* and *⚡ Active 18h ago* pills in the row
under Bo's name, either side of *Vancouver, WA*, are not reasons: `buildCard` prints them
whatever the score.)

Note what did *not* appear anywhere: the bio component scored 0.134, below the 0.15
threshold, so no "your bios both mention…" line was claimed. Reasons are emitted from
evidence or not at all.

### 5. It learns, gently

Every swipe nudges a small map of per-tag affinities (`lr = 0.15`, super likes 1.5×, passes
push down more softly than likes push up). Only tags from the interest vocabulary are learned,
and any other key is dropped the next time the map is saved, because a card's interests are
someone else's to write and they land in your own document. Values are clamped to `[-1, 1]`,
rounded to four decimals, pruned below `|0.01|` and capped at 60 entries so the user document
stays tiny. It is a bag of scalars, not a model — which is precisely why it costs nothing to run
and can be explained in a sentence.

### 6. Icebreakers

Template-based and deterministic: shared interests first, then shared bio tokens, then a
shared city, then a personality-flavoured generic. A template with an unfilled placeholder is
never emitted — if there is nothing specific to say, you get a good generic opener instead.

### 7. What it costs to run

All of it happens on the main thread while the deck loads, so it is measured rather than
assumed. `npm run bench` synthesises a deterministic candidate pool — seeded PRNG, bios
spliced out of the real seed corpus so lengths and vocabulary are honest, 4–9 real interest
tags, full personality vectors, one metro area's worth of coordinates — and times both stages
with `process.hrtime.bigint()`:

```
$ npm run bench          # 2.1 GHz Xeon vCPU, Node 22; median run, warm-up discarded

  candidates   buildCorpus   rankCandidates        both  µs/candidate
          32       1.01 ms          2.41 ms     2.98 ms          93.1
         100       2.06 ms          6.97 ms     8.84 ms          88.4
         500       12.0 ms          36.0 ms     43.9 ms          87.8
        2000       42.5 ms           140 ms      182 ms          91.1
       10000        197 ms           713 ms      939 ms          93.9
```

The pool is bit-identical between runs, but the timings are not: a shared vCPU moves them a
few percent either way, and independent harnesses measuring the same engine landed between
82 and 94 µs per candidate. Read the shape, not the third digit.

Both stages are linear: 312× the candidates costs 315× the time, so the engine has no hidden
cliff, only a rate — about **90 µs per candidate** end to end on that machine. The deck asks
for 60 (`CANDIDATE_LIMIT`), which is **~5 ms**. Roughly a third of the ranking cost is
re-deriving *your* bio vector once per candidate, which would be the first thing to hoist if
this ever needed to be faster — at 5 ms it does not.

The script takes `--sizes=60,500,…` and `--json`, so it stays useful for checking a change
rather than only for producing this table.

---

## The zero-cost architecture

| Constraint | Consequence |
| --- | --- |
| Firebase **Spark (free)** plan only | **No Cloud Functions.** All logic is client-side. |
| No paid LLM/embedding API | Matching is a local, deterministic engine (TF‑IDF + cosine + vector compatibility). There is no `fetch` to any AI provider, ever. |
| No Cloud Storage (needs Blaze on new projects) | Photos are optional user-supplied external image URLs; without one, or when the one linked does not load, a demo profile shows its bundled illustrated portrait and anyone else a deterministic generated SVG avatar. No uploads. |
| No build step at runtime | Plain classic scripts, which one small loader runs in a fixed order. No bundler, no npm runtime deps. Node is dev-only, for tests and the seed export. |
| Must be demoable with zero setup | **Demo mode**: if Firebase is not configured or not reachable, the entire app runs off `localStorage`, seeded from bundled profiles. Without a config the Firebase SDK is not even downloaded. |

The practical upshot: the free Spark tier's hosting allowance — 10 GB stored, 360 MB a day
transferred — and its 50k/20k daily Firestore reads/writes are far more than a small
deployment will use, and there is no resource in the stack that can bill you by surprise,
because none of them are enabled. The quota table is in
[docs/DEPLOY.md](docs/DEPLOY.md#11-staying-at-0).

---

## Connecting your own Firebase project

Two ways, neither of which requires a rebuild:

1. **From the app.** Settings → *Connect your own Firebase project* → paste the config object
   from the Firebase console. It is validated, stored in `localStorage['zc.firebaseConfig']`,
   and takes effect on reload. There is a Reset button that puts you back in demo mode.
2. **In the file.** Replace the placeholder values in
   [`public/js/firebase-config.js`](public/js/firebase-config.js) and deploy.

The app decides its mode at load: a placeholder-looking `apiKey`, an absent `firebase` global
(offline, blocked, ad-blocker), or any throw from `initializeApp` all land you in demo mode
with a single `console.info` line saying so. That fallback is a supported, tested path — never
an error dialog.

Full walkthrough: **[docs/DEPLOY.md](docs/DEPLOY.md)**.
How the pieces fit together: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Tests

```bash
npm test          # node --test   (no dependencies, no install)
npm run check:seed # fails if public/js/seed-data.js drifted from seed/profiles.json
```

### Unit suites

Twenty-one suites on Node's built-in runner — **714 checks**, no install, no browser, seconds:

| Suite | What it pins down |
| --- | --- |
| `tests/auth.test.js` | The real `public/js/auth.js`, nothing mocked but the browser globals it reaches for, on the demo backend. Its firebase-backend checks also stand in for `onAuthStateChanged`, over the demo store, and where a connection must be gone they make that store's reads fail the way Firestore's do. Covered: the salted credential vault (including the documented weak fallback when `crypto.subtle` is absent), sign-up and sign-in, the session record, `onChange`, and the three route guards, including a guarded page the back-forward cache hands back after its own Sign out, which leaves for the sign-in page and goes on following the session after that. The guards' `?next=` is held to this site against every trick it has met: protocol-relative, absolute, `javascript:`, backslashes, and a tab, newline or carriage return after the first slash, which the URL parser deletes and which once turned `/\t/evil.example` into `//evil.example` — an open redirect that fired on opening the link. Addresses on internationalised domains sign up as typed (Indic top-level domains, whose vowel signs are combining marks, included) and as a browser's email field punycodes them. A profile that could not be read is never sent to onboarding: `requireProfile` waits for the read that replaces it (one already out, or, offline, the one coming back online starts), and otherwise rejects for the page to show its own error, as it does when that second read fails too with the browser still online. A session for an account deleted on another device writes no profile back when it reads the profile afresh (on a page load, or coming back online), and the question the store asks before a save would build a missing profile (`accountState`) ends that session too, which sends a guarded page to the sign-in page. Asked through `leaveIfGone`, as Settings asks it when a deletion prompt is refused for an account that may have gone, a "gone" answer leaves once, for a sign-in page told by a word which sentence to say, and only a word it has a sentence for is carried (`constructor` is not); an account still there leaves the page where it is, and a sign-out made in another tab while the question was out is followed then, while the page's own Sign out made meanwhile is never taken for one, whatever Firebase answers. A name from the sign-in provider, or the one a sign-up left on the Firebase record, comes without the controls that set a direction, and one made of nothing but them is not saved again on every page load: taken as it was, it went back each time into the name the store had kept empty. |
| `tests/csp-sync.test.js` | The `<meta http-equiv>` copy of the Content-Security-Policy on every page equals the `firebase.json` header minus `frame-ancestors`, and sits before the first `<link>` and `<script>` — two copies of a policy drift apart unless something forces them together. And `connect-src`, the directive an injected script would send your data out through, may hold only the page's own origin and hosts under `googleapis.com`, where the three Firebase SDKs the pages load were measured to connect and nowhere else, each source listed in the test with its reason, so widening it is a deliberate edit rather than a quiet one. And `vercel.json`, a third copy that Vercel serves the site with because it never reads `firebase.json`, has to send the same headers as `firebase.json` on every path the site serves (the CSP with its `frame-ancestors`, the other three security headers and the `Cache-Control` tiers), with neither file giving one path two values for a header. |
| `tests/boot.test.js` | What the pages decide before their first paint, run in a bare VM with just enough of a document to watch it. `firebase-config.js`, which runs from `<head>`: it marks `<html data-backend>` with the backend the page is about to try, adds the Firebase SDK's three tags only for a real config (none in demo mode, which never uses it), in the order they run and with `async = false` so the page's scripts run after them, leaves the mode undecided until a later script reads it (in `<head>` the SDK has not run), initialises the SDK once however often it is read, survives being loaded twice without fetching the SDK twice, and corrects the mark to demo when a saved config's SDK never arrives, so demo-only notices are not left hidden. And `auth-boot.js`, under the sign-in page's heading: a sign-up link gets the sign-up mark and exactly `auth.js`'s sign-up heading before the card is parsed, any other link leaves the page as it ships, and `auth.js` clears the mark once it has drawn the view, so the tabs are never overruled by it. And `loader.js`, the one tag at the end of every page's body: it adds the scripts its `data-scripts` names, in that order, the same way, reads nothing of the app, refuses (and reports) anything that is not a file in `js/`, and holds every form's submit, so a form sent before its script has run never goes to the browser's own GET, password in the address. |
| `tests/companions.test.js` | The 31 companions. Every voice file is whole, each of them is an adult, and no line of theirs is one the server's own filter would refuse. The pages made from those files by `npm run build:companions` are up to date, and each carries its AI label and the picture a shared link shows. The numbers on the plans, refunds and create pages are the ones `server/app.mjs` keeps to, and the create form offers what `server/made.mjs` accepts. `vercel.json` passes `/api/` on and calls the daily clear-out, and the service worker leaves `/api/` alone. |
| `tests/contrast.test.js` | Reads the three palette blocks out of `style.css` and holds the flat fill/ink pairs — and body text on each neutral surface — to WCAG AA in light and in both darks, and the deck's four action glyphs to the threshold their size calls for, at rest and on hover. A label on a two-stop gradient — the primary and send buttons, your own chat bubbles, the "how it works" numerals, the plan ribbon, the premium badge — has no single background but does have a worst one, so every rule in either stylesheet that declares such a fill as its background and a text colour beside it is found and held to AA at the lowest point along the whole line, not just at its two stops, because the darkest point of a gradient need not be a stop. Those six must keep being found, so a sweep that stopped finding rules fails rather than passing, and the heart in the wordmark is exempt by name, as WCAG exempts a logo; the lowest label today is 5.07:1. Glass over photos, `color-mix` and text clipped to its own gradient have no second flat colour to measure against, so they are left out and said so rather than measured badly. It found white text on dark's `--danger` at 2.85:1, on the button that deletes your account. |
| `tests/data-store.test.js` | The demo storage adapter, loaded for real in Node against a `localStorage` shim: seeding (32 profiles, inbound likes, both conversations, idempotency, force re-seed), user create/update deep-merge semantics with wholesale `interestAffinity` replacement, swipe/match/undo idempotency, the places at the candidate limit going to people in reach before people out of it (who still come back while there is room, for the engine to drop), messaging with unread counters and the 1000-char cap, daily usage limits per plan, the reports lifecycle (file, list, retract, purge on account deletion), a pass aimed at a deleted account staying with its author as it must in firebase mode, a paused profile's face shown only to the accounts the rules show it to, a reset that keeps the accounts made in this browser, and export/import/reset round-trips. A store that cannot be read is a failure rather than an empty answer wherever a page would show the empty answer as a fact: your filed reports, retracting one (which would otherwise say it had already been removed), and the swipes, matches and messages the data export writes out as your whole record. And `getMatches` and `getMatch` hand over the same public projection of the other person that the live list does, as the Firestore adapter's do — never their address, birthdate or block list. A birthdate the profile page saved with a two-digit year is read as it was saved, 1900 to 1999, so its age still follows its birthdays, except where that would be past 120 and the stored age stands. A name, pronouns and a place are saved without the controls that set a direction (a name holding U+2069 then U+202E turned the lines of ours that quote it backwards), and the cut to 60 comes after, so 60 letters with controls among them keep every letter. Stored with them by another client, they are read without them by the account itself, in the face other accounts are shown and in a conversation, while what is stored stays as it was. A bio and a message keep them, as written. A character that ends a paragraph is kept in a name, pronouns and a place only as a space, saved or read, while a bio keeps its line breaks. A like stored with its count moves the counter in the same call, and one found on record is not counted again. A swipe a deck noted and did not live to store is stored and counted by the next page load, through the run `app.js` makes on every page, and stored uncounted when it was noted on an earlier day; until then the deck is not dealt that person. The page that noted a swipe leaves it to its own deck, and a swipe another page stored from its note is told as its own rather than as a decision made elsewhere, once that page has forgotten the note, by its absence, and before it has, by the stamp it puts on the note before it writes. A page forgets only the note it made, never one another page has put in its place, and a note another page put in its place holds it until it goes, so the deck that made it, its write finding that page's like on record, is told it as a decision made elsewhere, whether that page has forgotten its note by then or not, while one another page took before then is still told as its own. A swipe that cannot be stored yet keeps its note, and every note behind it, for the next page, while one the store refuses for good is dropped and the notes behind it are stored. Deleting an account forgets the notes it left on the device, and only its own, and the notes are bounded at 120, the oldest let go first. |
| `tests/database.test.js` | One set of checks run over two databases: the stand-in in memory that every other server test leans on, always, and the real SQL in `supabase/migrations/` when `ZC_PG` names a Postgres that has it loaded, so the stand-in cannot quietly behave better than the thing it stands in for. Requests arriving together cannot take more than the day's cap between them, a payment message counts once, an invitation thanks both sides once, a private code replaces the last one, and deleting somebody leaves nothing of theirs. On Postgres it also checks that the two roles a browser can use may read and run nothing. The totals here are without Postgres. |
| `tests/docs.test.js` | The claims this README makes about itself: that every `**N checks**` total is one `scripts/claims.js` stands behind, that every path and `npm run` incantation in the docs resolves, and that no spec exists without a line describing it. And two that the configuration makes: that CI's `verify` job runs the unit suite on the oldest Node `package.json` admits — it said 18 while nothing ran 18, and four tests fail there — and that `npm run check:claims` can read the summary of the runner it starts, which from Node 23 it could not until it named the TAP reporter. Documentation is the one part of this project that fails silently; this is the cheapest check there is, so it runs on every push. |
| `tests/filter.test.js` | What `server/filter.mjs` makes of what people type, and of what a language model writes. Lists of ordinary sentences, each with the answer it has to get: suicide and self-harm, being hurt by somebody, being under 18, a child and anything romantic, asking whether this is a person, and beside each list the everyday talk that sounds like it and must be let through. A line from a model that claims to be human, begs somebody to stay, or gives a link or a phone number is thrown away. |
| `tests/injection.test.js` | No shipped script can hand a browser a string to parse as markup or run as code — `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `srcdoc`, `eval`, `new Function`, string-bodied timers, `javascript:` URLs — with comments and string literals blanked first, so a sink named in prose is not mistaken for one in use. Shipped means every `.js` file under `public/`, the service worker included, and the body of every inline `<script>` in a page — today only `404.html`'s, which the CSP lets run by its hash, and a hash pins the bytes, not what they do. In a dating app almost every string on screen was typed by somebody else. |
| `tests/limits.test.js` | Every bound in this app is written down twice — once in `public/js/profile.js`, which enforces it while you type and names it in the message, and once in `firestore.rules`, because a client-side limit is a courtesy. This reads both files and refuses to let them drift: no limit the form accepts may be one the rules refuse, the private document and the public projection must state each bound identically, and the rules' photo-link allowance must be exactly six of what the editor permits per link. Plus the two rules that made those caps necessary: every key a `hasOnly` allowlist admits must be one something in the same validator looks at, and a list whose *length* is bounded must have its *contents* bounded too, counted per occurrence, because one element can be a megabyte. And every closed vocabulary the rules pin — report reasons, genders, themes, plans, interest slugs — must be exactly the list the client offers, because the client validates against its own copy and cannot see the rules refuse a slug it added: a report reason added to the dialog alone would be an abuse report that cannot be filed, refused with nothing named. The first of the two rules above found `discovery/{uid}.personality` accepting anything at all, three lines from the `location` field that had the same defect and was caught by eye rounds earlier; it reads code with the comments stripped, because deleting a rule and leaving `// TODO: validate 'personality' here.` behind is the likeliest shape a real edit takes and the first version of the check passed against exactly that. |
| `tests/matching-engine.test.js` | Every hard filter including the mutual gender/age cases, the neutral missing-location path, `tooFar` (the distance verdict the store's candidate walk acts on) agreeing with `scoreCandidate` case for case, score bounds, determinism, tokeniser and cosine behaviour (letter folds and modifier letters included), whole-word quoting in bio reasons and icebreakers, the place an icebreaker quotes set apart with the `quote` it is given (the pages pass `ZC.util.isolate`) and nothing else, learning clamp/prune/cap, learning only vocabulary tags (with `seed-data.js` loaded, as pages run it) and dropping any other key a stored map holds, a forged future `lastActiveAt` scoring as unknown, ranking tie-breaks, weight renormalisation, and a golden end-to-end score. |
| `tests/payments.test.js` | Selling the photo plans through Stripe, in `server/`, with a stand-in for Stripe. Nothing is on sale until every setting is there, and a live key is refused without a second switch; with test keys only the owner can buy, because a test card costs nothing and would hand out plans. Buying sends the person to Stripe's own page with the price of the plan they chose, and is refused to somebody who could not sign back in to it or who already has a plan. Only a message Stripe signed, over its exact bytes and in the last five minutes, changes a plan: it is told apart from an altered, stale or test-mode one, and says only whose subscriptions to read, so a repeated or late one sets the same plan. A cancelled or unpaid subscription is worth Free, and a declined card keeps its plan for a week while Stripe tries again. |
| `tests/photos.test.js` | The companion photo service in `server/`, driven through the same three requests a page makes, with the parts that cost money or keep data standing in, so it needs no key and no network. Each plan gets its own kind of photo and is refused the rest before anything is made or counted; a plan claimed in the request, or one nobody sells, is worth what Free is; and a photo is shown only to the person it was made for, and only while their plan includes it. Nothing a visitor writes reaches the image model: a request names a companion, a scene and a take off closed lists, and anything else in it is never read. Each plan stops at its own number of photos a day and the whole site stops inside the free allowance; a photo is made once, so asking for it again costs nothing; one that could not be made is given back, and one that was made but not kept still counts against the site, because the allowance is gone. Every companion looks at least 25, every scene says what is worn, and every photo comes labelled as AI-generated. And the Cloudflare call: what it sends, what it costs by the published price list, and each way it can refuse, told apart without repeating the service's words into a log. What counts as asking for a photo in words, what does not, and that nothing the help, age and content lists would have caught is ever answered as if it were only a request for one. Then the first portraits: they can be tried out only while the database says so, each is made once, and only a companion whose portrait was chosen sends photos. |
| `tests/projection.test.js` | What is public about an account, agreed in one place. The key set `projectDiscovery()` emits must equal the closed `hasOnly` lists in `firestore.rules`, and drift either way is named. So must the keys a private user document is written with, against `userDocOk`'s list and each nested validator's: the document the shipped store creates for a new account, at the top level and in each of its maps but `learning.interestAffinity`, whose keys are interest tags and so an open set, and the location the profile editor writes, which a new account does not have — a key the client writes and the rules do not allow is a refused sign-up or profile save in Firebase mode only, where no demo-mode test would see it. And, separately, a fully populated private account is projected and searched for sentinels, so `email`, `birthdate`, `blocked`, `learning` or `usage` cannot reach the public half even if somebody widens the rules to let them. And what is published must be what the projection's own, tighter rules accept: only interests from the vocabulary, and no `lastActiveAt` later than now, whatever the private document holds — the projection is written in the same transaction as the profile, so a refused value would fail the whole save (a refused activity stamp instead costs a second attempt that leaves the published one as stored). |
| `tests/pwa.test.js` | The manifest and the service worker carry no root-anchored assumptions, so the same `public/` installs and serves offline under a GitHub Pages project subpath as well as at a site root. And a new worker's install asks the server for the shell rather than the browser's HTTP cache, so the offline copy it stores is one deploy, not files from either side of one; has every file in hand before it stores any, so an install that fails partway leaves the cache its predecessor serves offline as it was; and reads each file as it arrives, because holding two dozen responses unread against the six connections a browser opens to a host left the new worker installing for good. And offline, a page is the copy its last online visit stored, whatever URL that visit asked for: a clean URL as Firebase Hosting answers (`/matches`, `/`), a query string, or a Pages project's bare subpath. The worker used to store each visit under that URL and look pages up offline by file name, so on Hosting the offline page stayed the one it installed with while every visit refreshed the page's scripts. And a visit stores what it fetched the way the install does, rebuilt from its decoded bytes whether it was redirected or not: on Hosting a visit used to write the page, its scripts and its stylesheets back with the headers of their compressed bytes ("gzip, 3238 bytes" over 10,014 for the matches page), over the install's clean copies. And the manifest's icons are read as images: a 192 and a 512 PNG for any purpose and a maskable 512, each the size it declares, the maskable one opaque to its corners with the heart inside the central circle a launcher may cut it to — it used to be the favicon SVG again, rounded corners and all. And Back and Forward, which ask for a page and for each script and stylesheet it loads with `force-cache`, are asked of the server `no-cache`, as Hosting's and Vercel's `no-cache` header has every other load asked, and every script and stylesheet is handed to the page marked `no-store`, online and offline, so a page Back loads again cannot take the copies the browser kept in memory; a page and an image are not marked, and the worker's own copies keep the server's Cache-Control. The mark makes each a response the worker built, which Chrome keeps no compiled copy of. Measured at 4x CPU in Chromium 158, twelve paired loads of the dashboard and the matches page: with Hosting's and Vercel's `no-cache` it cost nothing that could be told apart, since no load under a worker used a compiled copy, marked or not; with a lifetime on scripts (an hour in the runs; GitHub Pages gives them ten minutes, so there it is paid on a load within ten minutes of a file's last fetch), it cost each page 14 ms of script (45%) and 27 to 49 ms to its load event (the comment on `unshared` in `public/sw.js` has the runs). And offline, a page Back or Forward asks for, or a script or stylesheet it loads, that the worker has no copy of is taken from what the browser kept, as it was while `force-cache` was passed on, with the worker's own copy still first and, for a page, the 404 page last (a script or stylesheet neither holds fails as a network error): looking in the worker's copy alone, Back offline to a companion's page opened before the worker took the tab showed the 404 page. And the worker names a version, a hash of every file it stores on install, so a deploy that changes any one of them installs a new worker (`node scripts/build-sw.js` writes it, and the test fails until it has been run). A first install downloads the companions' site alone, held under 250 KB compressed, where it used to download the matching demo with it; opening a page of the demo stores the whole demo, and the next deploy's install keeps it. An install also stores the page each open tab arrived on and the pictures it shows, which the worker never saw fetched; offline, a page it has no copy of opens a page saying so rather than the 404 page; what visits store is held to 120 entries, oldest first, and never at the cost of the install's files; and a deploy's install fetches again what the last worker kept of visits, so a page opened once still opens offline, from this deploy. |
| `tests/seed.test.js` | The shape of all 32 seeded profiles against the data model, unique uids and emails, valid interest slugs, ages consistent with birthdates, and `seed-data.js` being in sync with `seed/profiles.json`. |
| `tests/server.test.js` | The companions' server in `server/`, asked for things the way a page asks, with its database in memory. A chat starts in one tap and remembers; a plan or an allowance claimed by a page is worth nothing; the day's messages run out where the plan says. A message about suicide or self-harm is answered out of character with where to find help, somebody who says they are under 18 is stopped, and a companion asked whether it is real says it is an AI. The language model, played by a stand-in, is given its share of the day and no more, and a line of its that fails the filter is never shown. Private codes, invitations, cancelling, made companions, dates, daily messages, reports, the waiting list, the owner's page, and the states companions are not offered in. |
| `tests/static.test.js` | Parses every HTML page: no dead local `src`/`href`, correct script load order (the scripts the one `loader.js` tag at the end of the body names, every one of them a file that exists, no page naming the Firebase SDK in a tag, and `firebase-config.js` fetching exactly the SDK CI tests against; plus the two scripts every page but 404's loads in its `<head>` — the stored theme, held to the key and themes `app.js` uses, and the Firebase bootstrap — and the sign-up view script the sign-in page runs under its heading), no inline script whose hash the CSP does not list and no `style=` attribute or `on*=` handler (the CSP would block them), no class token that the CSS does not define, and `lang` + `title` + viewport + description on every page. Then two things the pages depend on without naming them. The service worker's precache list names every file Hosting deploys, in any folder — the worker itself and the three files only crawlers read (the share image, `robots.txt`, `sitemap.xml`) aside — and nothing that does not exist, so a file added in a folder of its own cannot ship uncached and missing offline. And every glyph the stylesheets generate carries alternative text, because generated content is read aloud: a decorative one is given `''`, and the plan rows' ✓ and ✕, the only thing separating an included feature from a missing one, are announced as *Included:* and *Not included:*. Last, the plans page's placeholder usage rows are the rows `subscription.js` draws, label for label: they hold the plan cards where they will stay while today's counters load, and one short would move the cards by its height on every visit. And the matches page ships its conversation card visible, leaving the loading state to the stylesheet: a page and its scripts can come from two deploys, and a card shipped hidden for this deploy's `matches.js` to reveal stayed hidden, conversations and all, under the previous deploy's. And three promises the two workflows make: CI's `emulator` job drives the store suite through the compat SDK the pages load, the version the suite itself reads from `firebase-config.js` and holds a pinned run to, CI's `emulators:exec` run of the browser suite fails the Firebase spec rather than letting it skip, and the Pages deploy waits for CI and publishes only a commit CI passed. And what the pages tell everything but a visitor: the landing page's Open Graph and Twitter tags repeat its own title and description and name a 1200x630 image that exists, on the canonical host; every page but 404's links an opaque 180x180 `apple-touch-icon`; exactly the pages behind sign-in, the three that are one person's own (a visitor's chats and account, the owner's figures) and the not-found page carry `noindex`, the first read from which page scripts run the auth guards; and `robots.txt` shuts nothing out and names a sitemap holding the landing page alone. |
| `tests/usage.test.js` | The daily counter's decision, `nextUsage(current, field, amount, today)`, as a pure function: same-day increment, a stale day resetting to zeros *before* the amount lands, an unknown field, a missing or corrupt record, the clamp at zero. Then the same decision through the demo adapter, so it is proven to persist and `canSpend` is proven to agree with it. |
| `tests/utils.test.js` | The pure half of `ZC.util` — numbers, timing on a hand-rolled fake clock, dates (a year below 100 kept as written, where the Date constructor made it 19xx, so a birthdate typed with a two-digit year has no age rather than 118), geo, hashing, avatars, URL parsing. Also holds the demo cast's portraits to the seed: every profile but the visitor's own has one in both shapes, nothing else ships in `img/people/`, each file is a self-contained SVG that fetches nothing, and a photo the person linked still beats the illustration. And `isolate`, which sets a name apart from a line of ours that quotes it, takes the name's own controls that set a direction out first, each of the nine wherever it sits, and turns each of the seven characters that end a paragraph, and the three that separate segments of a line, into a space, so neither a U+2069 nor the end of a paragraph in a name can end the quote early, nor a tab, U+000B or U+001F split it, while the three marks right-to-left text uses stay inside it. The DOM half needs a live document and belongs to the browser suite. |

### Browser tests

`npm test` covers what can be exercised without a browser: the matching engine, the demo
store and its daily counter, the auth backend, the pure half of the utilities, the seed
schema, the static HTML. It cannot reach the flows that only exist in a DOM — signing in,
the deck and its keyboard, the match burst, chat that persists, reporting someone, deleting
your account, and the service worker serving the app with the network gone. Those live in
`e2e/`: **1404 checks** across the twenty-one specs that need nothing installed but a browser, each
run at 390x844 and most of them at 1280x800 as well — plus a twenty-second, `10-firebase.e2e.js`,
which needs the Firebase emulators and skips, by name and reason, when they are not running.

Playwright drives them, and it is deliberately **not** a dependency: the promise that this
repo installs nothing holds, so you install the browser yourself and point Node at it.

```sh
npm install --prefix /tmp/pw playwright@1.63.0
npx --yes playwright@1.63.0 install --with-deps chromium

NODE_PATH=/tmp/pw/node_modules npm run test:e2e
```

With no Playwright at all the runner exits 3 with a one-line install hint, so "no browser
here" never reads as a failing test. See [`e2e/README.md`](e2e/README.md) for the spec
layout and for running one flow or one viewport.

That twenty-second spec, `e2e/specs/10-firebase.e2e.js`, is the only one that runs the app against
Firebase rather than `localStorage`: the real SDK, real Auth, real Firestore, and every result
read back out of the emulator instead of off the page. It drives the pages **with their real
CSP meta tag** — the emulators are reached through the page's own origin rather than by
relaxing the policy, which is the whole reason it can exist; the Limitations section explains
the constraint it is working around. With both emulators up the run is **1555 checks**, all
passing.

It did not start that way. On its first run one check was red, and it had found a real bug:
`ZC.store.updateUser` could not create a user document at all, because `normalizeUser` writes
`lastActiveAt: null` for an account that has never been seen while `firestore.rules` accepted
that key only as a string — two lines below an explicit allowance for a null `planSince`. The
demo adapter had always upserted happily, so the two adapters had quietly disagreed, and no
fixture in `rules-tests/` ever used a null there. The rule now accepts null, and two rules
checks pin the shape.

Without an emulator the runner prints `SKIP` and records nothing, so `npm run test:e2e` on a
bare machine is still 1404/1404 — and CI runs it both ways, so the skip path and the emulator
path are each exercised on every push.

### Security rules tests

Everything this README claims about privacy — that your email and block list are not
readable by other accounts, that nobody can mint a match with a stranger and then message
them, that the abuse queue cannot be enumerated — is a claim about one file,
`firestore.rules`, because there is no server to enforce anything else. Reading it
carefully is not evidence. `rules-tests/` executes it against the Firestore emulator:
**282 checks**, including the attacks each rule exists to stop.

```sh
npm install --prefix /tmp/zc-rules @firebase/rules-unit-testing firebase-tools

NODE_PATH=/tmp/zc-rules/node_modules npm run test:rules
```

Same arrangement as the browser tests: not a dependency, needs a Java runtime for the
emulator, and exits 3 when the tooling is missing so an environment problem never reads as
a failing rule. See [`rules-tests/README.md`](rules-tests/README.md).

### Store tests

The daily usage counter is the one piece of client logic where reading the code carefully is
as weak an argument as it was for the rules: whether two concurrent bumps collapse into one
is a property of a real database, not of anything visible in the file. `store-tests/` loads
the **shipped** `public/js/data-store.js` into Node — `window` aliased to `globalThis`,
`ZC.firebase.db` pointed at the emulator through the compat SDK — and drives it: **409
checks**, including 20 concurrent `bumpUsage` calls on one document storing exactly 20, the
midnight roll-over happening inside the same transaction, a bump writing `usage` and nothing
else, 30 bumps each with a whole-document save in flight across it storing exactly 30, an
account deletion that has to leave nothing of itself in any collection, a 520-message
conversation that has to stay live at its newest end, survive a rewind, and leave nothing
underneath it when it is finally unmatched, a page load whose bill is counted
document by document and has to come out the same against a swipe history twice as long — and
a match document the rules refuse, which has to come back as "no match" rather than as a
swipe the deck believes it lost, and the messaging and abuse-report paths — of what are now
thirty-nine facade methods, fifteen had never run against a real Firestore at all, so the documents
the adapter writes had never met the rules that judge them. And, in both directions, the two documents an account is
split across: the counter the transaction stores and the projection the profile save
publishes are each replayed against the real `firestore.rules` on a separate project, because
a refusal of the projection costs something either way: a profile save writes it in the same
transaction as the private document, so the whole save fails, and sign-up writes it on its
own, where a refusal throws nothing, logs nothing anybody reads, and simply stops the account
appearing in other people's decks.

```sh
npm install --prefix /tmp/zc-emu firebase @firebase/rules-unit-testing firebase-tools
npm install --prefix /tmp/zc-sdk firebase@10.12.2   # the compat SDK the pages load

export ZC_STORE_SDK=/tmp/zc-sdk/node_modules
NODE_PATH=/tmp/zc-emu/node_modules npm run test:store      # the store suite
NODE_PATH=/tmp/zc-emu/node_modules npm run test:emulator   # rules, then store, one boot
```

Booting the emulator costs most of a minute, which is why both suites share
`rules-tests/emulate.js` and a single `emulators:exec`. `npm run test:rules` still runs the
rules suite alone, exactly as it did before.

Two honest edges. Every assertion reads the **stored document**, never `bumpUsage`'s return
value — a bump whose write failed still hands the caller the figure it computed, so a check
that trusted the return value could pass against a store that saved nothing. And most of the
suite runs with permissive rules, because the store `context.js` loads is not signed in as
anybody. Two ways close that gap. One replays the exact value the transaction stored against
the real `firestore.rules` as the document's owner. The other hands the shipped store a
Firestore that `@firebase/rules-unit-testing` signs in with a mock token, so a call runs
under the real rules as that account; rewinds, account deletion, the deck, the conversation
list, the who-liked-you list, reporting, the match check and the account document's own
writes are run this way. `bumpUsage` is not, so for its transaction the replay is a narrower
claim than "the transaction passes the rules", and `store-tests/` says so.
See [`store-tests/README.md`](store-tests/README.md).

### The numbers in this README

Every "**N checks**" above is a claim about a run, and until recently it was the one kind of
claim this project made that nothing executed. It went stale three times: a spec count that
stayed at nine after a tenth arrived, a "155/156 passing" that outlived the run it described,
and a "three writes" that was four for a mutual like. Each was caught by somebody reading
carefully, which is precisely the standard the rest of the repository refuses to accept.

The totals now live in [`scripts/claims.js`](scripts/claims.js), once, and are held to
account from both directions:

- `tests/docs.test.js` asserts the README quotes those numbers and no others, that every path
  and `npm run` incantation in the documentation resolves, and that no spec file exists
  without a line describing it. It also holds two promises made outside the prose: that CI's
  `verify` job runs the oldest Node `package.json` admits, and that the test run
  `npm run check:claims` starts prints a summary it can read. It reads files and starts one
  child `node --test` over a two-test fixture — no browser, no emulator — so it runs in
  `npm test` on every push.
- each runner compares its own summary against the same file at the end of a **complete**
  run, and fails if they disagree. A filtered run counts less by design and is not checked.
  The browser suite has two complete shapes, with and without the Firebase spec, and a total
  for each; a complete run in which any other spec skipped fails rather than passing
  uncompared, because nothing claims a number for it.
- `npm run check:claims` covers the one total no test inside the run can see: `npm test`'s
  own. It runs the suite in a child process with the TAP reporter named (Node stopped choosing
  TAP by default in 23) and reads the count out of its summary, and CI's `verify` job runs it
  straight after `npm test`.

So a suite that grows fails its own run until `scripts/claims.js` is updated, and updating
that file fails `npm test` until this README agrees. There is no order in which the two can
quietly drift apart. What is still not checked is prose — a sentence that has become untrue
while keeping its number — and `scripts/claims.js` says so rather than implying otherwise.

### CI

`.github/workflows/ci.yml` has three jobs. `verify` runs `npm run check:seed`, `npm test`
and `npm run check:claims` — the last runs the unit suite a second time, to hold its total
to `scripts/claims.js` as described above — on every push and pull request, across a Node 20,
22 and 24 matrix (`fail-fast: false`, so one version failing still reports the others) — no
install, no browser, seconds. Several majors are deliberate: pinning a single one once hid a
real breakage, because the test runner stopped matching a positional `tests/` directory
argument after Node 20 and `npm test` silently ran nothing on newer runtimes; and leaving the
newest LTS out hid another, because from Node 23 the runner no longer defaults to TAP and
`npm run check:claims` could not read the total on Node 24. 20 is in the matrix because it
is the oldest Node `package.json` admits, and `tests/docs.test.js` fails if it is not. `e2e` is
separate and runs the browser suite, installing Playwright and Chromium into the runner's
temp directory — never into the repo — in a step of its own, so a failed download reads as
infrastructure rather than as a red test. `emulator` does the same for the Firestore
emulator, and runs both suites that need one — `firestore.rules`, then the shipped store —
inside a single boot, because booting costs more than either suite does. The `e2e` job runs
the browser suite twice: once bare, which is what a contributor with nothing installed gets
and which proves the Firebase spec skips rather than silently passing, and once inside
`emulators:exec` with `--require=firebase`, which turns a skip of the Firebase spec into a
failing check. That makes it the only run in which every spec must execute, and therefore the
only one that can hold the 1555-check total to account. The `emulator` job drives the store
suite through the compat SDK the pages load (firebase@10.12.2, installed apart from the
testing library and passed in as `ZC_STORE_SDK`), and `npm test` fails if that pin and the
SDK `firebase-config.js` fetches disagree, or if the store suite reads any other version as
the pages'. There are no secrets and no deploy step — deploying stays a
deliberate local `npm run deploy`. The GitHub Pages demo has its own workflow, which
publishes main's tip only after CI has passed on it. The Vercel demo is deployed by Vercel's
own Git integration, outside CI, and does not wait for it.

---

## Project layout

```
.
├── public/                  # the entire deployed site
│   ├── index.html           # the companions' front page
│   ├── companions.html      # all 31 of them
│   ├── companions/<uid>.html  # generated: a page each
│   ├── chat.html            # talking to one
│   ├── create.html          # making one
│   ├── account.html         # plan, private code, invitation, a copy, deleting
│   ├── plans.html           # Free, Plus and Action
│   ├── terms.html, privacy.html, refunds.html, safety.html
│   ├── owner.html           # for the owner: the funnel, reports, waiting list
│   ├── data/companions.json # generated: the short version of all 31
│   ├── data/voices/         # everything each of them can say
│   ├── swipe.html           # the matching demo's landing page
│   ├── auth.html            # sign in / create account
│   ├── dashboard.html       # the swipe deck
│   ├── profile.html         # profile editor + live preview
│   ├── matches.html         # match list + chat
│   ├── settings.html        # preferences, Firebase config, danger zone
│   ├── subscription.html    # plan comparison (simulated premium)
│   ├── 404.html
│   ├── img/people/          # generated: the demo cast's illustrated portraits
│   ├── img/icons/           # generated: install icons (PNG, from favicon.svg)
│   ├── img/share/           # generated: the companions' link-preview cards
│   ├── img/og-image.png     # generated: the matching demo's link-preview card
│   ├── robots.txt           # crawl everything; sitemap.xml lists the public pages
│   ├── css/
│   │   ├── style.css        # design tokens, layout, forms, buttons
│   │   ├── components.css   # deck, chat, plans, overlays
│   │   ├── companions.css   # the companions' pages
│   │   └── people.css       # generated: each companion's colours
│   └── js/
│       ├── theme-boot.js        # the stored theme, set from <head> before the first paint
│       ├── firebase-config.js   # ZC.config / ZC.firebase — decides demo vs firebase, from <head>; fetches the SDK only for firebase
│       ├── auth-boot.js         # the sign-up view, drawn before the sign-in page's first paint
│       ├── loader.js            # runs the page's scripts, in order, after the SDK where there is one
│       ├── utils.js             # ZC.util / ZC.ui — DOM, avatars, toasts, modals
│       ├── text-direction.js    # ZC.util.isolate and its helpers — a name keeps its own direction inside our lines (demo pages only)
│       ├── seed-data.js         # generated: ZC.SEED_PROFILES, ZC.INTEREST_TAGS
│       ├── data-store.js        # ZC.store — one API over Firestore *or* localStorage
│       ├── matching-engine.js   # ZC.matching — the ranking engine (also a Node module)
│       ├── auth.js              # ZC.auth — sessions, guards, humanised errors
│       ├── app.js               # ZC.app — nav, theme, toasts, badges
│       ├── api.js               # ZC.api — the one place that talks to the server
│       ├── shell.js             # ZC.shell — header, footer and offers on the companions' pages
│       └── <page>.js            # one controller per page
├── seed/profiles.json       # source of truth for the demo cast
├── seed/portraits.json      # how each of them is drawn
├── server/                  # everything a page may not decide for itself: docs/SERVER.md
│   ├── main.mjs             # the real parts, put together
│   ├── app.mjs              # every address under /api/, and what each plan comes with
│   ├── base.mjs             # who is asking, and the calls to the database
│   ├── filter.mjs           # what a message, and a reply, is checked for
│   ├── remember.mjs         # which facts are kept
│   ├── voice.mjs            # a reply from a companion's written lines
│   ├── brain.mjs            # a reply from a language model
│   ├── made.mjs             # companions people make
│   ├── scenes.mjs           # guided dates
│   ├── dev/                 # the whole site on this computer (npm run dev)
│   ├── companions.mjs       # how each companion looks, in words
│   ├── shots.mjs            # the photo plans, and the closed list of scenes
│   ├── prompts.mjs          # the words the image model is given, built from those two
│   ├── cloudflare.mjs       # the one call that makes a photo, and what it costs
│   ├── photos.mjs           # who may ask for what, how often, and who is shown it
│   ├── tries.mjs            # trying out a companion's first portrait before anybody sees it
│   ├── payments.mjs         # selling the plans through Stripe: off until the owner turns it on
│   └── where.mjs            # the US states companions are not offered in from 1 January 2027
├── supabase/                # the server's database, and the few lines Supabase runs
├── scripts/
│   ├── build-companions.js  # regenerates the companions' pages from their voices
│   ├── build-share-images.js  # regenerates public/img/share/ (Playwright, not a dep)
│   ├── check-voices.js      # is every companion's voice complete?
│   ├── build-seed.js        # regenerates public/js/seed-data.js
│   ├── build-portraits.js   # regenerates public/img/people/ (DiceBear, not a dep)
│   ├── build-og-image.js    # regenerates the share image and app icons (Playwright, not a dep)
│   ├── bench-matching.js    # times buildCorpus + rankCandidates (npm run bench)
│   ├── claims.js            # the check totals this README quotes, in one place
│   └── check-claims.js      # holds `npm test`'s own total to that file (check:claims)
├── tests/                   # node:test suites
├── e2e/                     # browser suite (npm run test:e2e — Playwright, not a dep)
│   ├── run.js               # the runner
│   ├── harness.js           # Playwright lookup, static server with the real server/ behind /api, browser session
│   └── specs/*.e2e.js       # one flow each
├── rules-tests/             # firestore.rules against the emulator (npm run test:rules)
├── store-tests/             # the shipped data-store.js against the emulator (test:store)
├── docs/                    # architecture, deployment, the companions' server
├── firebase.json            # hosting, headers, CSP
├── firestore.rules          # the actual security boundary
└── firestore.indexes.json
```

---

## Security notes

- **Firestore rules are the real boundary.** [`firestore.rules`](firestore.rules) validates
  writes against the data model: only the owner reads or writes their `users/{uid}` document;
  `uid` and `createdAt` are immutable after creation, and `email` can change only to the
  address on the caller's own sign-in token; bios are capped at 500 characters, interests at
  12, photos at 6; a swipe can only be created by its `from` user and
  its document id must be `from_to`; matches are readable only by their two participants and
  require proof of a reciprocal like to create; messages require participation and
  `from == request.auth.uid`. Everything else is denied by default.
- **Private fields stay private.** Other users only ever read `discovery/{uid}`, a projection
  holding the public fields (derived age, never the birthdate; coordinates rounded to ~1 km).
  Email, block lists, usage counters and learned affinities never leave `users/{uid}`, and the
  projection's key list is closed with `hasOnly` so a tampered client cannot widen it.
- **Strict CSP.** `firebase.json` ships
  `script-src 'self' 'sha256-hLOYNm57…' https://www.gstatic.com https://apis.google.com`,
  `object-src 'none'`, `frame-ancestors 'none'` and friends. Its `connect-src`, the way out
  for anything an injected script could read, names only the page's own origin and hosts
  under `googleapis.com`, because the three Firebase SDKs the pages load were measured to
  contact nothing else; `tests/csp-sync.test.js` fails on any source it does not list with a
  reason. There is exactly **one** inline `<script>` in the codebase and no `style="…"`
  attribute at all — styles that must be dynamic are set through the CSSOM. The one script
  is in `404.html`, which resolves its links against the service worker's scope so a nested
  missing path still points somewhere real; it cannot be an external file, because the 404
  page has to answer for paths whose own relative script URLs would 404 in turn. It is
  allowed by the `sha256-` above and by nothing else, so editing that block breaks it until
  the hash is recomputed —
  `tests/static.test.js` fails the build for a second inline body, for a `style=` attribute,
  for an `on*=` handler, and for a hash that no longer matches the script it allows. A hash
  pins the bytes and not what they do, so an edit that is re-hashed passes that check:
  `tests/injection.test.js` reads the body itself, for the same sinks it looks for in every
  other shipped script. Every page also carries the policy as a `<meta>` tag, because GitHub
  Pages cannot set headers; that copy is what makes it strict on a laptop too, and it has a
  cost — see Limitations.
- **No way to turn a string into markup at all.** Every bio, name, message and location label
  is inserted with `textContent` (via `ZC.util.el({ text })`), and there is no longer any
  escape hatch to forget: `el`'s old `html` prop — the project's one `innerHTML` assignment,
  documented as "trusted markup only" and never once used — has been removed, and
  `tests/injection.test.js` fails the build if it or any relative (`outerHTML`,
  `insertAdjacentHTML`, `document.write`, `srcdoc`, `eval`, `new Function`, a string-bodied
  timer, a `javascript:` URL) appears in a shipped script. The CSP is the second line of
  defence here, not the first. Photo URLs are restricted to `https://`.
- **The Firebase web API key is not a secret.** It identifies your project; it does not
  authorise anything. Access control lives in the rules file, which is why that file is worth
  reading before you deploy.
- **Geolocation is opt-in and degradable.** `Permissions-Policy` limits it to same-origin, and
  a denied prompt just leaves you picking a city from a list.
- **Demo credentials never leave the browser.** They are salted and SHA-256 hashed via
  `crypto.subtle` — which is a demo affordance, not a security design. See below.

---

## Limitations

These are real, and worth knowing before you show this to anyone:

- **The companions are for adults on their word.** One tick says somebody is 18 or over. That is
  not an age check, and New York, California and Colorado ask AI companions for one from
  1 January 2027, so they are not offered there from that day (`server/where.mjs`), going by
  where Vercel says a visitor is.
- **The companions' word lists miss things.** `server/filter.mjs` looks for talk of suicide, for
  people under 18 and for sexual or dangerous requests by their words. It is a first net. Reports
  go to the owner's page and nobody is paid to read them.
- **Without a language model the companions are simpler.** They pick from written lines by what
  kind of thing was said, so a long or unusual message gets a general answer. The chat says so.
- **The companions' pages have not been read by a lawyer**, and the business name and contact on
  the terms, privacy and refunds pages are still to be filled in. Both come before charging.

The rest are about the matching demo:

- **Offline mode did not work on the host this app ships to, until it was tested there.**
  `firebase.json` turns on `cleanUrls`, and Firebase Hosting answers every request for
  `something.html` with a **301** to `something`. The service worker precached the shell by
  those `.html` names, so every page it stored was a *redirected* response — and a browser
  will not let a worker answer a navigation with one: it becomes a network error. So the
  shell was cached, and every attempt to serve it offline failed, on every page. It went
  unseen for as long as offline mode existed because the e2e server answered `.html` with a
  plain 200, which Hosting never does; `e2e/specs/07-offline.e2e.js` was testing a host this
  app is not deployed to, and one of its checks passed on its own error message — the text
  `net::ERR_FAILED at …/matches` contains the word it was looking for. The server now
  redirects the way Hosting does (`superstatic`, the engine it runs, documents the 301), the
  worker stores each page without its redirect, and the spec fails against the old worker
  on all four of its navigation checks. A rebuilt copy also drops `content-encoding` and
  `content-length`: `blob()` returns decoded bytes, so a gzipped page was being stored as
  "gzip, 2892 bytes" over 9,119 bytes of plain HTML — Chromium serves that, and nothing should
  depend on every engine doing so. Every copy the worker stores is rebuilt now, including the
  ones an online visit writes over the install's; a visit on Hosting used to write the page
  and its scripts back with their compressed headers. Two more things in the same file went
  with it: `activate` deleted every cache on the origin — on GitHub Pages every project site a
  user publishes shares one, so the cache name now carries the deployment's path and cleanup
  stays inside it — and a failed runtime cache write escaped its `.catch` as an unhandled
  rejection. `tests/pwa.test.js` now runs the worker itself, not just reads it.
- **The sign-in page could send people to another site.** `?next=` is how a guard sends
  someone back after signing in, and its check refused `//evil.example` by looking at the
  second character. The URL parser deletes every tab and newline before it reads a URL, so
  `/<tab>/evil.example` passed as a site path and became `//evil.example` in
  `location.replace()`: for anyone already signed in, opening the link was enough, and for
  anyone else it happened the moment they signed in — the usual set-up for a fake
  "session expired" page. The check now refuses control characters and also resolves the
  address the way the browser will and requires this origin; `tests/auth.test.js` carries
  the three spellings.
- **For an hour after every deploy, returning visitors ran the previous deploy's scripts.**
  `firebase.json` served pages `no-cache` and scripts and stylesheets `max-age=3600`, under
  file names that never change, so a reload fetched the new page and took its scripts from
  the browser's cache without asking. The service worker did not help: its network-first
  fetch reads the same HTTP cache. It surfaced when a page started relying on its own
  script — the matches page shipped its conversation card hidden for the new `matches.js`
  to reveal, and under the old one there was nothing to tap — and the e2e suite could not
  have seen it: every session it opens routes the Firebase SDK away, and Playwright turns
  the HTTP cache off for any context that routes. Scripts and stylesheets are `no-cache`
  now; Hosting answers each revalidation with a `304` and no body, measured against a live
  Hosting site. `e2e/specs/07-offline.e2e.js` serves the app with Hosting's own headers to a
  browser of its own, changes a script under it, and fails if a reload runs the old one,
  with a service worker or without. GitHub Pages still caches every file for ten minutes and
  cannot be told otherwise.
- **Blocking stops contact, not visibility — and only the rules make even that true.**
  Your block list lives in your private `users/{uid}` document and is deliberately left
  out of the public `discovery/{uid}` projection, because publishing who somebody has
  blocked is its own disclosure. That has a consequence worth stating plainly: somebody
  you have blocked still sees you in their deck. Their client cannot filter you out
  without reading something that would tell them they had been blocked, which is the one
  thing a block is supposed not to announce, and there is no server to filter for them.
  What a block does do is stop them reaching you: `firestore.rules` refuses to create a
  match when the other party has blocked the caller, and a rule may read a private
  document no client can. That also keeps **a block durable whatever the likes say**. An
  unmatch on its own now turns the ender's like into a pass, so the other side has no like
  left to prove and cannot write the match document again, and neither can a stale deck tab
  or a pending-match note on either side. A conversation ended before that change still has
  both likes under it, though, and for those the block is what stops the other side writing
  it again.
  The Firebase adapter used to carry a "and they have not blocked me" filter that ran
  against a projection with no `blocked` field: it excluded nobody while looking like it
  did, and the demo adapter's working copy of the same check hid the difference. It is
  gone, and the comment in its place says where the enforcement really is.
  One more honest edge, since the point of all this is not telling somebody they were
  blocked: the refused match writes — two of them, since the client tries once more dated by the
  like it answers, or by the other person's last visit when that is later, in case its own clock
  was the reason — are 403s in the network tab whatever the app does with them, so anyone
  driving the SDK themselves can see the denial. What the app controls is
  whether it *volunteers* the reason, and it no longer does — the console line names the
  document that was not written and nothing else. That removes the casual tell and not the
  determined one, which is the most a client-side project can claim.
- **A match check that fails after the swipe is stored is finished on the next page load,
  but only by the device that lost it.** `recordSwipe` writes the swipe and then looks for
  a reciprocal like; if that second half fails — a dropped connection at the wrong
  moment — the swipe stands and no match document is written. Nothing used to retry it:
  a match document was only ever created from inside `recordSwipe`, and by then neither
  side would call it again for that pair, because my swipe exists so the person is
  filtered out of my deck for good, and their like is answered so I leave their
  who-liked-you list. A mutual like with no conversation, in an app whose entire purpose
  is producing one.

  What ships now is the reconciliation pass this bullet used to say had not been written.
  It is a **note, not a sweep**, and the difference is the whole design: `unmatch` used to
  delete the match document and leave *both* swipes, so every conversation ended that way is
  still byte-for-byte "mutual like with no match document", and a sweep would reopen each of
  them on every page load. An unmatch now turns the ender's like into a pass, which no repair
  writes a match for, and `store-tests/specs/16-reconcile.store.js` executes what it leaves.
  So the failing client writes a note before it starts, and the next page load finishes what
  **this device** knows it began: three reads and one write, and **zero reads on a page load
  that owes nothing**, which is what makes running it on every page free. The repair reads
  the swipe rather than trusting the note, because the rules prove only that the other person
  liked *me* and never look at my side — a note that outlived its swipe would otherwise be a
  server-permitted resurrection.

  The limit that remains, and it is real: it is **device-local**. A note lives in that
  browser's `localStorage`, so a check lost on a phone is not finished by the same account
  on a laptop, and a pair orphaned before this shipped stays orphaned. Repairing those would
  need the sweep, and the sweep is wrong for the reason above.
- **Both the badges and the conversation list are live now.** They used to
  be a 20-second poll that re-read every match *and a profile for each of them* — plus, on
  the premium plan, every inbound like and a profile for each of those — whether or not
  anything had changed. Two problems, one on top of the other. `getLikesReceived` read the
  caller's **entire swipe history** on every tick to work out which inbound likes were
  already answered: 437 reads for a month of ordinary use, 837 once that history doubled,
  on a timer. And the poll spent the rest of it again every twenty seconds for as long as
  a tab stayed open, against a Spark project's 50,000 document reads a day.

  The badges moved first, and this bullet then said so in a way that implied the whole page
  had — it had not, and the correction stayed here for several rounds while `matches.js` kept
  its own `LIST_POLL_MS` timer. Measured against the emulator before removing it: **2N reads
  a tick**, which at ten conversations is **3,600 an hour from one open tab, 86,400 a day —
  1.7× the entire daily quota**, and the whole thing gone in fourteen hours from one person
  leaving one tab open. Plus one more 2N on every window focus and one on every message sent.
  It is now zero: `listenMatchViews` delivers the same conversation views, pushed. The page
  calls `getMatches` **no times at all**, which `e2e/specs/03-matches.e2e.js` asserts by
  wrapping the method and counting — one check covering all four call sites that were removed.

  Both now subscribe. A Firestore snapshot listener bills the documents it
  first delivers and then only the ones that change, and the rows `listenMatches` delivers
  carry no profiles, because a badge draws a number — that contract is unchanged, which is
  precisely why the list got a second method rather than an option on the first.
  The two share **one** subscription. The first version of this paragraph said that was a
  saving — that a second `onSnapshot` would have Firestore deliver twice and bill twice —
  and **that was wrong**, checked against Firebase rather than against this repo's own
  counter. The client SDK shares one server target between listeners on *exactly* the same
  query, so the second costs nothing whether or not anything here is shared. Sam Stern, of
  the Firebase team: *"Assuming those are on the same device, yes they share the same
  listener and the query will only happen once. This is only the case because the queries
  are exactly the same."* The suite's counter tallies per delivered callback, which is the
  right model for the first-snapshot-then-changes rule and the wrong one here — a place the
  instrument and the bill come apart, and the place it was believed anyway. It is not the
  only one: a `get()` of a query a live listener already holds is counted document by
  document too, though the SDK can answer it from the listener's target, and
  `store-tests/harness.js` says to treat such a count as an upper bound.
  What sharing actually earns is that the property holds **by construction** rather than by
  an undocumented optimisation that survives only while the two queries stay byte-identical;
  plus one error channel, one cached first delivery for a late subscriber, and one
  refcounted teardown.
  `store-tests/specs/15-live-list.store.js` counts the rest, and those numbers are the bill:
  the badge costs six, the list costs six more for the faces and nothing for the rows, idle
  costs nothing, one conversation changing is one read, and a new match with a stranger
  costs two.
  `store-tests/specs/11-live-cost.store.js` counts it rather than quoting the
  documentation: twelve matches cost twelve reads to subscribe, **nothing at all** while
  nothing happens, and **one** read when one conversation changes.
  The who-liked-you count has a blind spot the poll did not, and closing it is why that
  listener remembers rather than recomputes. Its query watches swipes aimed *at* you, so it
  never fires when *you* answer somebody — the badge kept counting a person after you had
  passed on them. `recordSwipe` already knows it answered them, so it says so directly,
  which costs no read at all; a stranger newly liking you costs three, whether eight people
  were already waiting or eight hundred.
  What is left is not zero, and it is paid more often than this paragraph used to say. It
  said the first subscription costs one read per match and two per person waiting, and that
  every reconnect pays that again. Both halves were true, and the second was the smaller
  one: **"first" means first on this page**, and every page here is its own HTML document
  with a fresh SDK, so every *navigation* is a first subscription. Before a page does
  anything of its own it resolves the account and subscribes the nav badge, which comes to
  **`1 + max(1, N)` reads for N conversations, on every page load** — seventeen at sixteen
  conversations, which is about 2,900 page loads a day for the entire deployment before
  anything else reads at all. `store-tests/specs/21-navigation-cost.store.js` pins that
  floor as what it is rather than as a virtue, so a change to it in either direction has to
  be made on purpose, and says what a fix would take: the badge only needs the conversations
  with something unread, and nothing can query a match document for that today.
  The premium half was cheaper to fix, and is fixed. The likes listener paid two reads per
  person waiting — their like, and then a `get` to learn whether it had been answered — and
  the second was a read of a document that, for a like still waiting, by definition does not
  exist. It now asks through the same batched lookup the deck uses, ten people at a time:
  nine people waiting went from nineteen reads on every page to eleven. And on a load like the
  ones measured, `matches.html` no longer pays for that lookup twice. On premium its
  who-liked-you list asks for the same people the badge is counting, and in a browser in
  firebase mode it asked before the badge's first count had arrived on every load measured,
  so both read the account and ran the lookups. A
  list that asks before that first count now waits for the badge's answer instead: three
  billed reads fewer at twelve people waiting, the account and two lookups. It never takes
  the word of a count that has already delivered, because such a count cannot hear you
  answering somebody from another tab. (The sender query was never paid twice: a `get` of a
  query a listener already holds is answered from that listener's target.)

  One part of it was being paid over and over, and is not any more. Every page here is its
  own HTML document, so the per-page memo behind the faces starts empty on every navigation:
  opening the list, tapping into a conversation and coming back re-read a `discovery/{uid}`
  for every conversation, each time. Nothing in the client covered that — offline persistence
  is not enabled, so each page load gets a fresh SDK with an empty cache and every one of
  those reads reaches the server. `fetchProfiles` now keeps the faces it reads in
  `localStorage` for **five minutes**: measured, a cold page load costs 2N and the next one
  costs N. Five minutes is `TOUCH_THROTTLE_MS` and takes that number deliberately — the
  conversation list renders "Active 4h ago" out of the cached document's `lastActiveAt`, so
  the TTL is also how wrong the activity line may be, and a cache must not outlive the
  interval at which the field it carries is itself rewritten. Unlike the shared stream above
  this one really is a read saving, and the difference is the point: there the SDK was
  already doing it, here nothing was.
  `store-tests/specs/17-face-cache.store.js` counts it, then spends most of its length on the
  ways a cache is worse than no cache — an entry past its window, a clock corrected
  backwards, a face filed under the wrong uid, an older stored shape, a cache that is not
  JSON, storage that is full, and a profile that is missing and must not be remembered as
  missing. On premium the who-liked-you panel files its faces in the same cache, after the
  list, and eviction used to go by age alone: with more than forty faces between the two, the
  likers outlived the conversations the cache is for, and the next page load paid for those
  again. A fresh conversation face now goes last, and the spec holds the panel to evicting
  none of them.
- **Client-side gating is only as strong as the Firestore rules.** Daily like limits, premium
  features and rewinds are enforced in the browser because the free plan has no server to
  enforce them on. A determined user with devtools can bypass any of it. The rules stop data
  *corruption* and cross-user reads; they do not — and on Spark cannot — implement rate limits
  or entitlement checks.
  Who liked you is the clearest case, and it was weaker than that sentence admitted. The rules
  let anyone read the likes aimed at them, so a free user with devtools can always find out.
  But the app was doing it for them: on the free plan, `matches.html` drew placeholder faces
  beside "free accounts never receive the real ones" while fetching every one of those
  profiles and keeping them in `localStorage` for five minutes — it only needed the number.
  It asks `countLikesReceived` for the number now, which reads no profile at all;
  `store-tests/specs/09-read-cost.store.js` checks the count reads exactly one document fewer
  per person waiting than the list, and leaves the face cache empty where the list fills it.
  So the sentence on the page is true of the page. It is not a lock.
- **The daily usage counter is atomic online, and only online.** It used to be a
  read-modify-write that two tabs could collapse into one increment. On the Firestore path a
  bump is now a single `runTransaction`: the user document is read *inside* the transaction, a
  pure function decides the new `usage` map, and `tx.update` writes that one field. Fixing the
  bump alone turned out not to be enough, and the tests that caught it are the point of this
  section: `updateUser` was a whole-document read-modify-write, and the deck then saved the
  learning map through it on every swipe, un-awaited across the counter bump that followed
  on a like or a super like — so whenever that save read the document before the bump
  committed and wrote it back after, it overwrote the increment the transaction had just
  committed. Making the bump atomic actually made that *worse*, because a one-round-trip
  transaction commits early enough to lose the race. So `updateUser` is now transactional
  too, which is the real fix: any two concurrent writes to the user document used to lose
  data this way, not just the counter.
  None of that is asserted from reading the code. `store-tests/` loads the **shipped**
  `public/js/data-store.js` and drives it against the Firestore emulator, reading back the
  stored document: 20 concurrent bumps store exactly 20 (the old shape stored **1**), 20
  racing across midnight likewise, and 30 bumps each with a whole-document save in flight
  across it store exactly 30 — that last check, the deck's own ordering when it was written,
  stored **19 of 30** and **17 of 30** against this round's own first attempt, which is how
  the regression was found. The deck no longer makes that call: it finishes the bump first,
  when the swipe has one, in the same transaction as the swipe itself, and then saves the
  learning map through `saveLearning`, a single-field write with nothing to read, so the check
  now stands for the overlap nothing sequences — a profile or settings save landing while a
  swipe bumps the counter.
  What is *not* fixed, and is worth knowing:
  - **Offline, nothing is stored.** A transaction needs a server round-trip, so it fails with
    no connection; the store warns, persists nothing, and returns the figure it computed —
    from the last usage this page read or committed for you when it has one, and otherwise
    from a fresh day. So the stored counter can still come back light where a count is a write
    of its own: a rewind's, made after the rewind, when the connection goes in between. That is
    deliberate: a counter that could not save must never take the deck down. A like or a super
    like is written in the same transaction as its count, so with no connection neither is
    stored, and the deck puts the card back and says the swipe did not save. The same goes for
    a count the rules refuse: the swipe is refused with it, and the deck says the same, where
    it used to keep the swipe and say the count could not be updated.
  - **The day is the device's.** The counter is one per account, filed under the local day of
    the device that last rolled it over, so two devices of one account can be on different days: a
    laptop on UTC is on Saturday while a phone in New York is still on Friday evening. The
    device behind used to take the later record for yesterday's and zero it, and round 31
    measured the two handing each other a fresh day on every deck load, 75 likes stored for a
    Free account whose day is 25. A device now spends against a record dated up to a day after
    its own (`tests/usage.test.js`, `store-tests/specs/02-rollover.store.js`). Which day it is
    stays the device's to say: the rules check the date's shape and nothing more, because a
    bound against the server's clock, measured, did not fit the evaluation budget on the bump
    (the note above `usageOk` in `firestore.rules`). A clock set forward past midnight is a new
    day, as it always was; one put back is not, unless its date goes back two days or more.
    Two devices in Pacific zones more than 24 hours apart still hand each other a fresh day
    for up to two hours a day. Outside those hours the device behind waits for its own day to
    pass the record's, which can be most of two days: a UTC-12 device at 00:30, behind a UTC+14
    one that had spent its day, is told the likes come back in 47h 29m.
  - **A swipe is not one write.** The *bump* is a single write of a single field — it no
    longer restamps `updatedAt` or republishes the public `discovery/{uid}` projection to
    mirror a field that projection deliberately excludes. The deck also records the swipe
    itself and saves the learning map, so an ordinary like is **three** document writes: the
    swipe, the counter, and the affinity map — **four when it is mutual**, because that is
    when the match document gets created. It was one more than that until the learning save
    stopped going through `updateUser`, which republished the projection for a field the
    projection has never carried.
    Those numbers are counted rather than described. They were prose for a long time, and
    `scripts/claims.js` names this exact sentence as one of the three that drifted before
    anything executed them — "a *three writes* that was four for a mutual like", caught by a
    person reading carefully. `store-tests/specs/19-write-cost.store.js` now runs it: a pass
    is **2**, an ordinary like **3**, a mutual like **4**, a like on a pair already passed
    **0**, a message **2** (the message and the conversation row it moves), ending that
    one-message conversation **3** (the like turned into a pass, then the message and the
    match, in three reads: the match, the message, and one more look once the match has
    gone, for a reply stored in between), a profile save **2** (the private document and its
    projection, in one transaction) — and every check names the documents, because three
    writes to the wrong places is also three writes.
    Reading one costs a write as well. A message read in a conversation open in front is
    **1** more, its reader's clear of their own unread count, on each page that has it open in
    front (two devices of the reader's, both in front, wrote one each), and
    `e2e/specs/10-firebase.e2e.js` counts it on the Write channel the reader's page sends
    it on. It was **2**: the page also forced a clear as the message landed, before the
    sender had raised the count it was meant to clear, so that write changed nothing and was
    billed all the same — 59 writes for 30 messages against the emulators, 29 of them
    acknowledged by the server as changing nothing. So a message exchanged in an open
    conversation is **3** writes, the sender's two and the reader's one, and a reader whose
    tab is hidden pays nothing until it is in front again, then **1** for everything that
    came meanwhile.
    Against the free tier's **20,000 writes a day**, three a like is about 6,600 likes
    across the whole deployment — passes are cheaper at two, so a real day's mix buys
    somewhat more than that.
    The swipe and the counter are one transaction, so they land together or not at all:
    written apart, a deck left between them kept the like and lost its count, and round 31
    measured a like at 24 of 25 stored and never counted when the deck was left 100 to 124 ms
    after it, the deck loaded again offering one like more than the plan allows. And the deck
    notes each swipe on the device as its card leaves, since the swipes it has announced wait
    their turn behind it: the page loaded next stores whatever a page left before storing it,
    counted on the day it was made, and until then the deck leaves those cards out. A like or
    super like stored that way is two writes, the swipe and its count, and three when it makes
    a match (a pass, and a swipe noted on an earlier day, write no count): the page storing it
    teaches the learning map nothing, and the deck that made it teaches it only if that deck
    is still open. Left straight after a run of five likes, a deck used to store one and deal
    three of the four it lost back on top of the next load. Device-local, like the match
    notes: a swipe noted on a phone is stored by the next page that phone loads.
  - **And a swipe used to be eight READS of the counter.** The deck consults it twice around
    every card — once before the spend, so a swipe past the limit is refused before anything
    is written, and once after, to repaint the hint, the limit banner and the buttons. Both
    answers come out of `users/{uid}`. `canSpend` needed two things from that document, the
    plan and the counters, and fetched it twice to get them: once for the plan, and once more
    inside `getUsage`. The repaint needs all three counters, so it called `canSpend` three
    times at once. Eight reads of one document that had not changed between the first and the
    eighth — a number nobody chose, just two functions each doing the obvious thing, and
    `getUsage` re-reading a document its caller already holds looks like nothing at all in a
    diff. Separating the decision from the fetch is what makes one read enough: `canSpend` is
    one, and `canSpendAll` answers every field from that same one. **A like is two reads now,
    a deck load one.** `store-tests/specs/20-spend-cost.store.js` counts them, and checks that
    the cheap answer is the *same* answer, field for field — a second opinion that disagrees
    is worth less than the reads it saves. Midnight cost writes as well: the roll-over is
    persisted, and three parallel questions each found the same stale record — in flight
    together, none of them can see another's reset — so each fired its own transaction and the
    first repaint of every day was three contended writes. One read means one roll-over. An
    open deck also asks once when the local day changes: at midnight, or when the tab is shown
    again on a later day. That is `canSpendAll` on a stale record, two reads and the one
    roll-over write `20-spend-cost` measures, and the day's first question would have paid
    that roll-over anyway.
  - **Demo mode is not immune.** It is per-device, but not "one tab at a time": the store
    listens for `storage` events and supports several tabs of the same browser, and the demo
    adapter's bump is still a `localStorage` read-modify-write two of them can race. It shares
    the same pure decision function as the Firestore path, which buys agreement between the
    two adapters — not a distributed guarantee. The same is true of the rewind's
    matched-pair refusal: `localStorage` has no compare-and-swap, so a reciprocal like landing
    in one tab between the check and the write in another is not excluded. It is bounded,
    which is the part worth knowing — `undoSwipe` no longer deletes a match or its messages
    under any circumstances, so losing that race costs a swipe row and a card back on the
    deck, not somebody's conversation. The Firestore path has no such window: the read and
    the delete are one transaction.
  - **The proof is an emulator over loopback**, not a claim about production latency.
    Contention windows are wider on a real network and the SDK's transaction retry budget is
    finite, so sustained contention can still exhaust it and fall back to the warn path.
  - And none of this makes the limit *enforceable*: that is still the bullet above.
- **Premium is simulated. No payment is processed.** The subscription page flips a `plan`
  field on your own user document after an explicit confirmation that says so. It exists so
  the gating logic can be exercised, not to sell anything. There is no payment provider, no
  charge, and nothing to cancel.
- **Demo auth is not real security.** In demo mode, accounts and salted password hashes live in
  `localStorage` on the device. Anyone with access to the browser has access to the account.
  It is a way to try the app without a backend, nothing more. Real security starts when you
  connect Firebase Authentication.
- **No photo uploads.** Cloud Storage requires the Blaze plan on new projects, so profiles use
  `https://` URLs you paste yourself, or else a deterministic generated SVG avatar. The demo
  cast ships illustrated portraits instead (see *Demo portraits* below). Those URLs are
  not proxied, scanned or moderated.
- **In firebase mode, a message sent with no connection waits in the page.** Offline
  persistence is not enabled, so the SDK holds the write in that page's memory until the
  server takes it. The chat draws it "Sending…" rather than as sent, and asks before the page is
  left while it waits — except when the page leaves because the account signed out, or another
  account signed in, here or in another tab: the held write belongs to the account that left and
  is not sent after that, so the page goes without asking and the message is lost. A browser
  that shows no `beforeunload` prompt — iOS Safari is one —
  lets the page go without asking, and the message is lost. The send button stays busy until
  the connection returns, so a second message cannot be queued behind it. If the other person
  wrote meanwhile, the held message still counts as unread for them but does not replace their
  newer message as the conversation's preview. If the connection takes more than a day to
  return, the rules refuse the held message, which would otherwise be filed a day or more up
  the thread. The words of a refused message go back to the box of the conversation they were
  written for, never to whichever conversation is open: with another one open, they wait for
  theirs to be opened again on that page, and if theirs has ended the page says the message
  was not sent.

  A report sent with no connection waits the same way, after its dialog has closed. While the
  browser says it is offline the page says the report is waiting for the connection, in the
  page rather than over it: at the foot of the open conversation, above the composer, or at the
  top of the list while no conversation is open, so the box, Send and the conversation's menu
  can still be used. Leaving asks first until the report is filed, with the same exceptions,
  and the offer to block comes once it is: for two reports filed together as the connection
  returns, one offer and then the other, never two dialogs at once. With the server out of
  reach and the browser saying it is online, nothing says the report is waiting, though
  leaving still asks.
- **An unsaved edit goes when the session does.** The profile editor asks before it is left
  with an edit unsaved, and Settings before it is left with a display name or a discovery
  change its Save button has not stored, except when the page leaves because the account
  signed out, here or in another tab, or another account signed in in another tab. The edit
  belonged to the account that left and could no longer be saved as it, so the page goes
  without asking and the edit is lost. Settings also goes without asking when it reloads
  itself, once a Firebase config is saved or cleared or the demo data is reset, and when it
  leaves for the landing page once the account has been deleted.
- **Deleting an account is not all-or-nothing, and a page left while it runs stops it
  part-way.** In firebase mode Settings asks who you are first, then deletes the account's
  documents and its sign-in in a walk of round trips that no transaction can cover from a
  browser on the free tier. From your answer until the deletion has finished the page is held:
  its links and Sign out answer nothing, and a reload, Back or closing the tab asks first. A
  page that is left all the same runs only until the next one comes up. Measured against the
  emulators, four runs at each size: a reload 150 ms after Continue, answered Leave, was back
  on Settings 177 to 202 ms after Continue at 390x844 (189 to 207 ms at 1280x800) with part of
  the account deleted and its sign-in still working. With each Auth request 400 ms slower,
  each Firestore post 150 ms slower and the load of Settings 1,300 ms slower, as on a slow
  phone connection, it was back the same way 1,477 to 1,483 ms after Continue (1,477 to
  1,505 ms at 1280x800). iOS Safari does not show that question at all, so there a reload,
  Back or closing the tab during the deletion stops it without asking. The page that came
  back used to say nothing of it. Settings now notes in the browser's `localStorage` that the
  deletion has begun before it deletes anything, and takes the note away once the sign-in has
  gone, so whenever Settings is opened for that account in that browser meanwhile — after a
  reload, after Back, or in a new tab once the old one was closed — it says that the deletion
  did not finish and that some of the data may already be gone, and offers to finish it.
  Measured the same way since, two runs at each speed and size, the reload was back 197 to
  212 ms after Continue (206 to 217 ms at 1280x800), and 1,492 to 1,498 ms slowed (1,519 to
  1,530 ms), saying so each time. It deletes nothing by itself: pressing "Delete my account"
  again, which asks who you are again, finishes it, as the second run looks up what is left
  and deletes it. Another browser, or one whose site data was cleared since, has no note and
  says nothing.
- **Once its match has gone, a conversation is found again only by account deletion, or by an
  unmatch asked for again from a page that still shows it.** In firebase mode the rules let
  the two people a match id names read and delete what is stored under it whether or not the
  match is still there, and refuse anything new there, so unmatch and account deletion look at
  the conversation, delete the match, and look again. Either person may still delete a match
  directly, whatever is under it, and a page closed between an unmatch's delete and its second
  look can leave a reply stored in between, as can a second look the server does not answer:
  the unmatch stands then, and one asked for again from a page that still shows the
  conversation looks under the pair once more. So can an account deletion whose look after a
  match's delete is not answered: it stops there, and its retry, the likes and the match
  already gone, finds that pair again only through the account's own words under it, so a
  reply from the other person stored in between stays, theirs. What is left stays readable and
  deletable by both, but the app lists a conversation only through its match, so beyond an
  unmatch asked for again from a page still showing it, only account deletion finds it again:
  from a like of either person's that names the pair, and last from the account's own
  messages, which it lists wherever they are stored, by a collection-group query the rules
  answer for `from == you` and for nothing wider. Run under the real rules, it took a message
  under a match the other person had deleted and a reply an unmatch had left, for each
  account, and a message under a pair the other person had left nothing naming, their match
  and both likes deleted or their own like passed. Passes are not looked under, which would
  cost a read each for what is all but always nothing, so under a pair whose likes have both
  since become passes, deletion finds a conversation only through the account's own words in
  it: one where only the other person wrote stays, theirs to read and delete.
- **Discovery scans candidate pages and ranks them in the browser.** `listCandidates` walks
  the public `discovery` collection with a cursor (newest-active first, with cheap mutual
  gender/age pre-filters and the engine's own distance filter) until the deck is full or a
  scan cap is hit, and the ranking then runs on the main thread during the page load.

  Distance used to be left to the ranking, so the deck's sixty places went to the newest
  people however far away they were, and the ranking then dropped them. A viewer in Portland
  with a 50 km limit, behind sixty newer people in New York, was told "You have seen every
  profile that fits your filters" while five people in Portland were on the page the walk
  had just read. Reading past the people a viewer's filters rule out costs reads: five in
  reach behind 300 out of it cost 307, where the empty deck cost 127. With nobody, or fewer
  than sixty, in reach among the newest 1,500 or so, a load reads to the scan cap, 1,561,
  plus a lookup for every ten in reach, or part of ten, on each page that held any: twenty
  in reach spread through 2,000 people, sixteen of them among the newest 1,560, on thirteen
  pages, cost 1,574 and dealt those sixteen, where the deck used to cost 127 and deal one,
  and fifty-nine in reach, all on the first page the walk reads, cost 1,567. Such a viewer
  pays for that walk on every load and every "Check again". With nobody in reach the deck
  is still empty — as it already was, at the same price, for a viewer whose gender or age
  filters ruled out that many.

  What that walk **costs to read** was, for a long time, the thing this bullet did not
  mention — it measured the CPU and nothing measured the bill. Excluding people you have
  already swiped on was done by reading your **entire swipe history**, on every deck load:
  measured against the emulator, **122 reads for a fresh account, 221 after a hundred
  swipes, 321 after two hundred**, growing forever, against 50,000 a day for the whole
  deployment. That is the same defect `getLikesReceived` had, in the same file, two
  functions apart — and the comment above this one argued it could not be fixed here,
  that the exclusion "cannot do that one id at a time". It can. Swipe ids are derived from
  the pair, so the ids are known without reading anything, and a key query bills the
  documents it returns with a floor of one: the deck now asks about people ten at a time and
  costs **the account, the pages it walks, and one lookup per ten candidates on each page,
  or part of ten**, each lookup billed a read for every swipe it finds, or one if it finds
  none. The swipes it finds are where the history still costs, and this bullet used to say
  it did not: "flat at 127 … whether the history behind it is fifty swipes or two hundred".
  That held for the history in that measurement, swipes on people outside the pool. A deck's
  swipes land on the people it showed, the most recently active, which is where the walk
  starts, and each of them is read again on every load while they stay among the newest: a
  lookup read for the swipe, and a page more of profiles for every page of them, about two
  reads a swipe. Measured the same way, **127 fresh, 187 after sixty such swipes, 367 after
  120, 507 after 200**, and 127 again once those people go quiet.
  `store-tests/specs/18-deck-cost.store.js` pins both cases as scaling properties rather
  than numbers.

  Ten at a time because the binding limit is not Firestore's ceiling of thirty but this
  project's own rules budget: the swipes read rule is evaluated once per value in an `in`
  list, and going over 1000 expressions is a `permission-denied` naming nothing.
  `rules-tests/specs/08-budget.rules.js` measures where that cliff sits — **20** — and
  fails if the batch ever loses its margin under it. Measured with `npm run bench` on a 2.1 GHz
  Xeon cloud vCPU under Node 22 — a deliberately slow stand-in, since no phone was actually
  measured — that costs ~90 µs per candidate and scales linearly: the 60-candidate deck the app actually
  loads takes ~5 ms, 500 candidates ~44 ms, 1,000 ~87 ms, 2,000 ~180 ms, 10,000 ~0.94 s. So
  the real ceiling is **around a thousand candidates per load** before ranking alone spends a
  100 ms frame budget, and a few thousand before it is visibly janky — more headroom than
  this section used to claim, and still nowhere near a real product. Past that the fix is a
  server-side pre-filter, which the free tier cannot host: the honest limit here is the plan,
  not the algorithm.
- **Moderation is a queue, not a team.** Report (with a reason and optional detail), block and
  unmatch are built in. Reports land in a `reports` collection capped at one per
  (reporter, subject) pair, visible only to their own author — and can be reviewed or
  retracted from Settings — and to the project owner, who reviews the queue in the Firebase
  console or with admin credentials. Nothing triages that queue automatically, and there is
  no in-app tooling for the owner to act on it.
- **The CSP ships in the markup, and that costs you local emulator development.** GitHub
  Pages cannot set response headers, so the `Content-Security-Policy` Firebase Hosting sends
  from `firebase.json` also travels as a `<meta>` tag in every page. A policy in the markup
  applies wherever the file is served — your own machine included — and an emulator on
  another port is a different origin, which `connect-src 'self'` does not cover. So a browser
  on `localhost:5000` will not talk to the Firestore or Auth emulator: sign-up simply does
  not move off the page, and the console says `Refused to connect to
  'http://127.0.0.1:8080/' because it violates the following Content Security Policy
  directive: "connect-src 'self' …"`. There is no server setting to unset, because no server
  is sending it. The two ways round — relax the meta copy while you work and put it back, or
  serve the emulator's paths from the page's own origin, which is what the browser suite does
  — are written up in
  [docs/DEPLOY.md](docs/DEPLOY.md#12-developing-against-the-emulators-in-a-browser). Neither
  is a fix; the constraint is the price of a policy GitHub Pages can honour at all.
- **The "AI" is classical ML, deliberately.** TF‑IDF, cosine similarity, weighted vector
  distance and a per-tag affinity table. It is explainable and free precisely because it is not
  a neural model, and it will not understand a bio the way a language model would.

---

## License

MIT — see [LICENSE](LICENSE). The profiles in `seed/profiles.json` are fictional.

### Demo portraits

Every demo profile except your own shows an illustrated portrait from `public/img/people/`,
never a photo: the cast is fictional, and a photo-real face on a dating card would read as a
real member. The faces are the [Lorelei](https://www.figma.com/community/file/1198749693280469639)
style by Lisa Wischofsky, released under CC0 1.0, rendered with [DiceBear](https://www.dicebear.com)
(MIT); the backdrops and shoulders are drawn by `scripts/build-portraits.js`. Each person gets a
square picture for round avatars and a tall one for the swipe card, where the face sits in the
top band the card's text leaves clear. The files are committed, so the site never calls an
avatar service. To change a face, edit `seed/portraits.json` and rebuild with DiceBear
installed outside the repo, the same way Playwright is:

```sh
npm install --prefix /tmp/dicebear @dicebear/core@9.4.3 @dicebear/collection@9.4.2
NODE_PATH=/tmp/dicebear/node_modules node scripts/build-portraits.js
```

A new seeded profile also needs its uid in `PORTRAIT_UIDS` in `public/js/utils.js` and its two
files in the `CORE` list in `public/sw.js`; `npm test` fails until all three agree.

Both hosts serve `.svg` as `immutable` for a year (`firebase.json`, `vercel.json`), and these
names carry no hash, so a face redrawn under the same name stays the old one in a returning
visitor's cache. Rename the files, and the path `portraitOf` builds, if a redraw has to reach them.

### Share image and app icons

`public/img/og-image.png`, the card a shared link shows, and the install icons in
`public/img/icons/` are committed PNGs drawn by `scripts/build-og-image.js`: the icons from
`public/favicon.svg`, the card from an HTML template in the script, in the matching demo's
colours, with Priya's illustrated portrait. To redraw them, borrow Playwright as the browser
suite does:

```sh
E2E_PLAYWRIGHT=/path/to/node_modules/playwright node scripts/build-og-image.js
```

The preview tags in `swipe.html` name the image by its absolute production URL, because
crawlers need one; everything else stays relative. Like the portraits, a redrawn PNG needs a
new file name to reach a returning visitor.
