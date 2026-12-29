# Architecture

How Zero Cost AI Dating is put together, and why it is put together that way.

Two sites share `public/`: the companions at the front door, which have a server of their own
([SERVER.md](SERVER.md)), and the matching demo, which starts at `swipe.html` and has none. §11 is
about the companions' pages. Everything before it is the matching demo.

The whole demo is static files. There is no server, no build step, no bundler and no
runtime dependency. `public/` is deployed verbatim; Node exists only to run tests and to
regenerate the seed bundle. Every design decision below follows from that one constraint plus
its sibling: it must also work with **no backend at all**.

---

## 1. The module graph

One global — `window.ZC` — with each file attaching its own surface to it. Files are plain
classic scripts wrapped in an IIFE with `'use strict'`, and each tolerates being loaded twice.

```
                          ┌──────────────────────┐
                          │   firebase-config.js │  ZC.config, ZC.firebase
                          │   demo?  firebase?   │  (the mode decision, made once)
                          └──────────┬───────────┘
                                     │
             ┌───────────────────────┼───────────────────────┐
             ▼                       ▼                       ▼
   ┌──────────────────┐   ┌────────────────────┐   ┌──────────────────────┐
   │     utils.js     │   │    seed-data.js    │   │  matching-engine.js  │
   │ ZC.util, ZC.ui   │   │ ZC.SEED_PROFILES   │   │     ZC.matching      │
   │ DOM, avatars,    │   │ ZC.INTEREST_TAGS   │   │  pure, no DOM, no    │
   │ toasts, modals   │   │ (generated file)   │   │  I/O, Node-loadable  │
   └────────┬─────────┘   └─────────┬──────────┘   └──────────┬───────────┘
            │                       │                         │
            └───────────┬───────────┘                         │
                        ▼                                     │
              ┌───────────────────┐                           │
              │   data-store.js   │  ZC.store                 │
              │  Firestore  ──or──│  one async API,           │
              │  localStorage     │  two adapters             │
              └─────────┬─────────┘                           │
                        ▼                                     │
                ┌───────────────┐                             │
                │    auth.js    │  ZC.auth                    │
                │ sessions,     │  requireAuth / requireGuest │
                │ guards        │  requireProfile             │
                └───────┬───────┘                             │
                        ▼                                     │
                 ┌─────────────┐                              │
                 │   app.js    │  ZC.app — nav, theme,        │
                 │   shell     │  toast host, badges          │
                 └──────┬──────┘                              │
                        ▼                                     │
   ┌────────────────────────────────────────────────┐         │
   │  dashboard.js · profile.js · matches.js ·      │◀────────┘
   │  settings.js · subscription.js                 │
   │  one controller per page, no cross-imports     │
   └────────────────────────────────────────────────┘
```

Rules that keep the graph acyclic:

- **Dependencies only point down.** `utils.js` knows nothing about the store; the store knows
  nothing about auth; auth knows nothing about any page.
- **Page controllers never talk to each other.** They share state through `ZC.store` and the
  URL, never through globals of their own.
- **`matching-engine.js` depends on nothing it cannot run without.** It is a pure function
  library that also works in Node (see §5), which is what makes it testable without a DOM. It
  used to be described as depending on nothing at all, and it reads one thing ambiently: when a
  caller passes no `tagIndex` — and every page passes none — it takes `ZC.INTEREST_BY_SLUG`
  from `seed-data.js`, and that table adds the category bonus, up to an eighth of the interest
  score. It also decides what `updateLearning` learns: with a table that holds anything, only
  its slugs are learned and any other key is dropped. With no table it still runs, without
  the bonus and learning every tag, which is the configuration every engine test ran in and
  no page does; `tests/matching-engine.test.js` now also scores with `seed-data.js` loaded,
  and fails if the fallback to it is removed.
- **Only `data-store.js` touches `firebase.firestore()`.** Only `auth.js` touches
  `firebase.auth()`. Nothing else in the codebase references the SDK, so the demo-mode fallback
  has exactly two places to get right.

### Public surfaces

| File | Attaches | Responsibility |
| --- | --- | --- |
| `firebase-config.js` | `ZC.config`, `ZC.firebase` | Runs in `<head>`. Read config (baked-in or `localStorage`), detect placeholders, mark `<html data-backend>`, fetch the SDK only for a real config, publish plan limits; on first read of the mode, initialise the SDK inside try/catch and decide `mode`. |
| `loader.js` | — | The one tag at the end of every page's body but 404's. Adds the page's scripts, named in its `data-scripts`, so they run in that order after the SDK. Runs nothing outside `js/`, and holds every form's `submit`, as none is the browser's to send (§2). |
| `utils.js` | `ZC.util`, `ZC.ui` | DOM helpers (`$`, `$$`, `el`), formatting (`timeAgo`, `fmtDate`), geo (`haversineKm`), deterministic SVG avatars, toasts, modals, focus-trapping, skeletons. |
| `seed-data.js` | `ZC.SEED_PROFILES`, `ZC.INTEREST_TAGS`, `ZC.INTEREST_BY_SLUG` | Generated from `seed/profiles.json`. Never hand-edited. |
| `data-store.js` | `ZC.store` | The one data API. Both adapters live here. |
| `matching-engine.js` | `ZC.matching` | Ranking, reasons, learning, icebreakers. |
| `auth.js` | `ZC.auth` | Sign-up/in/out, page guards, humanised error text, demo credential store. |
| `theme-boot.js` | — | Reads the stored theme and sets `<html data-theme>` from `<head>`, before the first paint. Reads only; `app.js` owns the theme. |
| `auth-boot.js` | — | `auth.html` only, under its heading. For a sign-up link, writes the sign-up heading and sets `<html data-auth-view="signup">` before the card is parsed. `auth.js` owns the view and clears the mark. |
| `app.js` | `ZC.app` | Shared nav and tab bar, theme application, toast host, live unread badges, `onReady`. |
| `photos.js` | `ZC.photos` | Asking a companion for a photo and showing it: the scene dialog, the request, the message bubble. Draws what the server answers and decides nothing. Needs `ZC.api.call`, and offers nothing without it. |
| `plans.js` | — | The companion plans on `plans.html`: which one is yours, prices, and buying, from the same answer. The page stands without it. |

---

## 2. Load order, and why it is fixed

Every page but `404.html` loads two scripts in its `<head>`, because what they set has to be
on `<html>` before the body is painted:

```html
<script src="js/theme-boot.js"></script>      <!-- <html data-theme>: the theme chosen in Settings -->
<script src="js/firebase-config.js"></script> <!-- <html data-backend>: the backend this page will try -->
```

`firebase-config.js` resolves the config there, so the stylesheet can lay out demo-only notices
(`[data-demo-only]`) from the first paint instead of having a script reveal them and push the
page down. With a real config it also adds the Firebase SDK's three tags, there and then (see
below); without one, which is demo mode and the live site, the SDK is never downloaded. It
leaves the mode itself undecided until something reads `ZC.config.mode`,
`ZC.config.isConfigured` or `ZC.firebase`: in `<head>` the SDK has not run yet, and every
reader is a script that runs after it. That first read also corrects `data-backend` if the SDK
never arrived.

`auth.html` runs one more, `js/auth-boot.js`, straight under its heading and before the card:
for a sign-up link (`?mode=signup`) it writes the sign-up heading and marks
`<html data-auth-view="signup">`, so the sign-up form is drawn from the first paint rather than
the sign-in form moved aside. `auth.js` clears the mark once it has drawn the view.

Every page then ends its `<body>` with one tag, which names the same block, in this order,
then the features it shares with other pages, if it uses any (`photos.js` and `plans.js` on the
plans page; `FEATURE_SCRIPTS` in `tests/static.test.js` lists them by page), then at most one
page script:

```html
<script src="js/loader.js" data-scripts="js/utils.js js/text-direction.js js/seed-data.js js/data-store.js js/matching-engine.js js/auth.js js/app.js js/<page>.js"></script>
```

`loader.js` adds a tag for each, and `firebase-config.js` adds the SDK's, all with
`async = false`. Tags added by a script that way run one after another in the order they were
added, so the order is the one every page used to spell out in tags:

```text
firebase-app-compat.js, firebase-auth-compat.js, firebase-firestore-compat.js   (real config only)
utils.js, text-direction.js, seed-data.js, data-store.js, matching-engine.js, auth.js, app.js, <page>.js
```

- Why not tags in the HTML: a tag there is fetched whatever the mode, about 150 KB compressed
  of SDK that demo mode never runs, and the only way to make one conditional before the parser
  reaches it is `document.write`, which `tests/injection.test.js` bans.
- Added tags block neither the parser nor the first paint. The SDK's are added from `<head>`,
  so on a Firebase page they download from the start rather than once the parser reaches the
  end of the body.
- The page's scripts run once the markup above the loader is parsed, as before, but no longer
  before `DOMContentLoaded`. Every script that waits for that event checks
  `document.readyState` first, and the window's `load` event (and so `pageshow`) still waits
  for them. So an ordinary load's `pageshow` now comes after a page's boot rather than around
  it: `matches.js` re-opens its conversation list on `pageshow` only for a back-forward restore,
  as a list that had already failed by then was otherwise re-opened unasked. A browser test
  that drives a control from the markup waits for `load` (`formReady` in `e2e/harness.js`).
- The forms are drawn before the scripts that send them have run, and none is meant for the
  browser to send: no form here has an action, as a static site has nothing to send one to.
  Sent early (Enter in a sign-in box a password manager filled while the scripts still loaded),
  one went as a GET to the page itself, with the email and the password in the address, the
  history and the host's log. `loader.js` holds every `submit` from before any page script
  can run; each page script's handler still runs, and already stops the browser's own send.
- `firebase-config.js` reads the `firebase` global on the first read of the mode, from the
  scripts that run after the SDK's, so that decision never races the SDK.
- Everything is a **classic** script. No `type="module"`, because modules defer by default and
  because the shared `ZC` global is the entire module system here.
- If the SDK fails to load — offline, blocked, corporate proxy, ad-blocker — `firebase` is
  simply `undefined`, the scripts after it still run, `isConfigured` is false, and the app runs
  in demo mode. That is a supported, tested path, not an error state.
- `swipe.html` uses the same block with no page script (`app.js` is its controller).
  `404.html` loads no external script at all — not `utils.js`, not `app.js`. It has to
  answer for nested missing paths, whose own relative script URLs would 404 in turn, so it
  ships fully self-contained with one hash-pinned inline block.

`tests/static.test.js` asserts this order on every page, and that no page names the SDK in a
tag, so a copy-paste slip fails CI rather than the browser. `tests/boot.test.js` runs both
scripts that add tags, and the submit hold, and `e2e/specs/06-layout.e2e.js` checks that no
demo page asks gstatic for anything and that Enter on a sign-in form whose script is held sends
nothing.

---

## 3. Two modes, one decision

```
                     ┌────────────────────────────────────┐
                     │ localStorage['zc.firebaseConfig']? │
                     └───────────────┬────────────────────┘
                          yes ┌──────┴──────┐ no
                              ▼             ▼
                    use that config    use baked-in config
                              └──────┬──────┘
                                     ▼
                  ┌──────────────────────────────────────┐
                  │ apiKey placeholder-looking?          │
                  │ /^your-|^AIza\.\.\.|REPLACE_ME/i     │
                  │ projectId starts with "your-"?       │
                  │ global `firebase` missing?           │
                  └──────┬───────────────────────┬───────┘
                   any yes│                      │all no
                          ▼                      ▼
                  ┌───────────────┐    ┌────────────────────────┐
                  │  mode='demo'  │    │ firebase.initializeApp │
                  │ ZC.firebase = │    │      inside try {}     │
                  │     null      │    └───────┬────────────┬───┘
                  └───────────────┘      threw │            │ ok
                          ▲                    │            ▼
                          └────────────────────┘   ┌──────────────────┐
                                                   │ mode='firebase'  │
                                                   │ ZC.firebase =    │
                                                   │ {app,auth,db}    │
                                                   └──────────────────┘
```

The decision happens once per page load and is published as `ZC.config.mode`. Exactly one
`console.info` line reports it. Nothing else in the codebase re-derives it — everything reads
`ZC.store.mode` or `ZC.config.mode`.

Plan limits also live in `ZC.config`, and the gates read them there rather than asking the
plan's name: the store's `canSpend` takes the daily budgets, `app.js` and `matches.js` take
`seeLikedYou`, and the deck and the matches page's profile card take `adaptiveWeights`. The
plans page prints the same table, so a value changed there moves the page and those gates
together. A limit no gate reads is a promise the plans page makes and nothing keeps, which is
what `adaptiveWeights` was while the deck and the card decided by the plan's name:

| Limit | Free | Premium |
| --- | ---: | ---: |
| `likesPerDay` | 25 | ∞ |
| `superLikesPerDay` | 1 | 5 |
| `rewinds` | 0 | ∞ |
| `seeLikedYou` | no | yes |
| `adaptiveWeights` | no | yes |

---

## 4. Data model

Firestore documents and demo-mode records are **the same shape**, deliberately: the demo
adapter stores maps of the identical objects, so a profile exported from one can be imported
into the other and the matching engine cannot tell the difference.

### `users/{uid}`

```js
{
  uid, email, displayName,
  createdAt, updatedAt, lastActiveAt,        // ISO strings
  profileComplete: boolean,
  plan: 'free' | 'premium',  planSince: ISOString | null,

  profile: {
    birthdate: 'YYYY-MM-DD' | null,
    age: number | null,                      // denormalised for filtering
    gender: 'woman' | 'man' | 'nonbinary' | 'other',
    pronouns: string,
    bio: string,                             // <= 500 chars
    photos: string[],                        // 0..6 https URLs; with none, or a first one that does not
                                             // load, a bundled portrait (demo cast) or a generated avatar
    interests: string[],                     // 0..12 slugs from INTEREST_TAGS
    personality: { openness, conscientiousness, extraversion, agreeableness, stability },
    location: { label, lat, lng } | null,
    showAge: boolean, showDistance: boolean
  },

  preferences: {
    interestedIn: ('woman'|'man'|'nonbinary'|'other')[],
    ageMin: number,        // >= 18
    ageMax: number,        // <= 100
    maxDistanceKm: number, // 1..500, where 500 means "anywhere"
    notifications: boolean, // false hides the nav's count badges and holds no listener for them,
                            // at once in every open tab of the browser that saved it, and on
                            // another device from its next page load
    theme: 'system' | 'light' | 'dark',
    discoverable: boolean
  },

  learning: { interestAffinity: { [tagSlug]: number }, likeCount, passCount },
  usage:    { date: 'YYYY-MM-DD', likes, superLikes, rewinds },
  blocked:  string[]
}
```

`ZC.store.DEFAULT_USER` is this shape with sane defaults; every writer merges into it, so a
document written by the profile editor and one written by sign-up are structurally identical.

The rules hold `users/{uid}` to this shape at every level. The top-level key list is closed
with `hasOnly`, and so are those of `profile`, `profile.personality`, `profile.location`,
`preferences`, `learning` and `usage`, so an account cannot pad its own document with fields
no part of the app reads; `tests/projection.test.js` compares each list with the keys the
client writes into that map. For a while only the top level and `personality` were closed.
Closing the rest cost evaluation budget the validator did not have — a request may evaluate at
most 1000 expressions — and it was bought back without loosening anything, by dropping type
tests the operation after each already enforces and by asking `identityUnchanged` about one
diff of the document instead of making three comparisons. `rules-tests/specs/08-budget.rules.js`
measures the costliest document the store writes on create, on a routine update and on the
update that corrects a stored email, and fails below five clauses of headroom on any of them.

### `discovery/{uid}` — the public projection (Firebase mode)

In Firebase mode `users/{uid}` is readable **only by its owner**. What other people see is
`discovery/{uid}`, a projection the store mirrors automatically on every profile save:
display name, `profileComplete`, `lastActiveAt`, the public `profile.*` subset (derived age
but never the birthdate; coordinates rounded to ~1 km) and the mutual filter preferences
(`interestedIn`, `ageMin`, `ageMax`, `maxDistanceKm`, `discoverable`). Because it holds the
age and never the birthdate, a birthday changes nothing in it by itself: every presence touch
writes the age its device's date gives into the same `discovery/{uid}` update as
`lastActiveAt`, so the new age reaches other decks on the person's next visit, and an age
published by a device whose date was behind (a slow clock, or a time zone the birthday has not
reached) is put right by the next visit from one whose date is not. A birthdate the profile
page saved with a two-digit year, before it refused one (the date box holds 06/15/90 as
`0090-06-15`), is read as 1990 by that touch and by every read, as the page read it when it
saved it, so its age goes on following its birthdays until the owner types the year in full;
the editor asks for that under the box as soon as it opens. Read that way `0000` to `0008`
are 1900 to 1908, and their birthdays take them past 120, an age the rules refuse on every
write of the document, so past 120 the stored age stands (`ageFromStoredBirthdate` in
`public/js/data-store.js`, `store-tests/specs/06-projection-order.store.js`). Email,
birthdate, block lists, usage counters and learned affinities never leave the private
document, and the rules close the projection's key list with `hasOnly` so a tampered client
cannot widen it.
Candidate listing, the matches list and "who liked you" all read the projection; the demo
adapter keeps a single local store since nothing ever leaves the browser there. "Who liked
you" reads it only on the premium plan: the free plan's panel shows a number, and asks
`countLikesReceived` for it — the same sender query and answered-lookup as
`getLikesReceived`, without the profiles. It used to call the list and draw `.length`, which
read every waiting liker's projection and cached it for five minutes on the one plan whose
page says it never receives them.

On premium, matches.html asks for the list while the nav badge's `listenLikesReceived` is
counting the same people, and run in Firebase mode in a browser, the list's call landed before
the badge's first count on every load measured. Both used to do the whole job. The sender
query need not have been paid twice — a `get` of a query a listener already holds can be
answered from that listener's target — but the account read and the answered-lookups were:
three reads more at twelve people waiting. The Firestore adapter's two likes reads now go
through `waitingLikers`, which joins a live count that has not yet delivered its first count and takes
its answer. Only until then, and deliberately: after its first count a live count works from
answers it remembers, and a remembered answer cannot see one this account gives from another
tab, so a list that took it would name somebody already answered.
`store-tests/specs/12-live-likes.store.js` pins both halves.

### The rest

| Collection | Id | Shape |
| --- | --- | --- |
| `swipes` | `${from}_${to}` | `{ id, from, to, action: 'like'\|'pass'\|'super', createdAt }` |
| `matches` | `[a,b].sort().join('_')` | `{ id, users: [uidA, uidB], createdAt, lastMessage, lastMessageAt, unread: { [uid]: number } }` |
| `matches/{id}/messages` | random | `{ id, from, text, createdAt }` |
| `reports` | `${from}_${about}` | `{ id, from, about, reason, details, createdAt }` — one per (reporter, subject) pair; readable/deletable only by its author; the owner reads the queue in the console |

**Deterministic ids are load-bearing.** Because a swipe id is `from_to` and a match id is the
sorted pair, both writes are idempotent: re-recording the same swipe cannot create a duplicate
match, and two devices racing to record the reciprocal like converge on the same document.
This is how mutual matching works without a Cloud Function to arbitrate — and the Firestore
rules enforce the id convention so a client cannot invent one.

`ZC.store` hands pages a denormalised `MatchView` rather than a raw `MatchDoc`:

```js
{ matchId, otherUid, other /* public face, UserDoc-shaped */, createdAt, lastMessage, lastMessageAt, unread }
```

`other` is the other person's public face in both adapters: the `discovery/{uid}` projection,
filled out to the `UserDoc` shape. The Firestore adapter can read nothing else. The demo
adapter stores whole documents and builds the same face from them through the same
projection, because its `getMatches` and `getMatch` used to hand a page the other person's
private record — email, birthdate and block list included — from the facade methods whose
Firestore half never could.

### Interests

`ZC.INTEREST_TAGS` is exactly 48 `{ slug, label, emoji, category }` entries across ten
categories (`outdoors, arts, food, music, fitness, tech, travel, homebody, social, mindful`).
Profiles store slugs only; labels and emoji are looked up through `ZC.INTEREST_BY_SLUG` at
render time, so renaming a label never migrates data. Adding or renaming a slug is different:
`firestore.rules` accepts only these slugs in `discovery/{uid}`, so it needs a rules deploy
as well, and `tests/limits.test.js` fails until the two lists agree. The list is generated into
`public/js/seed-data.js` from `seed/profiles.json` by `scripts/build-seed.js`, and
`npm run check:seed` fails if the generated file drifts.

---

## 5. The storage layer

`ZC.store` is a promise-based facade with one job: **make the rest of the app unable to tell
which backend it is talking to.** Every method is `async`; no page ever touches `firebase`.

```
   pages ──▶ ZC.store  ─┬─▶ Firestore adapter   (mode === 'firebase')
                        └─▶ localStorage adapter (mode === 'demo')
```

`ZC.store.ready` resolves when the chosen adapter is usable. In demo mode that includes
seeding: on first run the 32 bundled profiles are written into `zc.demo.users`, with each
`lastActiveOffsetHours` converted to an ISO timestamp *relative to now* — which is why the
demo cast never looks like it went quiet in 2026.

### Firestore adapter

- Reads and writes `users`, `swipes`, `matches` and the `messages` subcollection directly.
- Queries are shaped to match `firestore.indexes.json`: candidates by
  (`profileComplete`, `preferences.discoverable`, `lastActiveAt`), swipes by (`from`,
  `createdAt`), inbound likes by (`to`, `action`), matches by (`users` array-contains,
  `lastMessageAt`), and, for account deletion alone, the account's own messages across
  every conversation by `from`, a collection-group query on the single-field index the
  file's `fieldOverrides` declares for it.
- `sendMessage` moves the preview (`lastMessage`, `lastMessageAt`) only when the message is at
  least as new, by `createdAt`, as the preview it would replace; a message that waited in the
  page for a connection and lands after a newer one raises the unread count without replacing
  the newer preview.
- `listenMessages` is a real `onSnapshot` subscription; the returned function unsubscribes.
  It listens with `includeMetadataChanges`, so a message this client wrote that the server
  has not yet acknowledged arrives with `pending: true`, and arrives again without it once
  the server has it. That happens on every send, online included, for the length of the
  round trip. After the first delivery it passes a snapshot on only when a message changed,
  its pending state included, so a connection dropping or returning on its own delivers
  nothing, as the demo adapter's `deliver()` drops an unchanged list. matches.html draws a
  pending message "Sending…", and takes it off again when the server refuses it and the SDK
  takes it back. It asks before the page is left while a send is unfinished, because offline
  persistence is off and leaving would lose a message the server does not have.
- Client-side filtering finishes the job the indexes cannot: mutual gender/age/distance
  filtering happens in the matching engine, not in the query, because Firestore cannot express
  a mutual predicate and the free plan has nowhere else to run one.

### localStorage adapter

Seven keys, all under one prefix, each holding a JSON map keyed by id:

| Key | Contents |
| --- | --- |
| `zc.demo.users` | `{ [uid]: UserDoc }` |
| `zc.demo.swipes` | `{ [swipeId]: SwipeDoc }` |
| `zc.demo.matches` | `{ [matchId]: MatchDoc }` |
| `zc.demo.messages` | `{ [matchId]: MessageDoc[] }` |
| `zc.demo.session` | the signed-in uid |
| `zc.demo.reports` | `{ [reportId]: ReportDoc }` |
| `zc.demo.seeded` | seed version marker |

Plus `zc.demo.credentials` (owned by `auth.js`; the store's `resetDemo` only reads it, to keep
the accounts made in this browser) and `zc.firebaseConfig` (written by the settings page; the
settings page and the sign-in page can each remove it). Most access goes through a
`readJson(key, fallback)` / `writeJson(key, value)` pair that swallows corrupt JSON,
private-mode exceptions and quota errors, warns once, and keeps the UI alive. A demo user who
fills their quota gets a toast, not a white screen. The exceptions are the readers whose empty
answer somebody would be shown as a fact: the match stream the badge
and the conversation list share, everything that says who liked you, the filed reports and
`retractReport`, and the data export's swipes, matches and messages. They read through
`readJsonResult` and reject, or report to their listener, instead of answering `{}` — read
the forgiving way, a store that could not be read told somebody they had reported no one, and
called a report still in the queue already removed. The Firestore adapter's `getMyReports`,
`getSwipes`, `getMatches` and `getMessages` likewise refuse an answer that came from the local
cache rather than the server, because offline `get()` answers from the cache instead of
failing. So do `deleteAccountData`'s reads, and the read of a conversation's messages that
`unmatch` and `deleteAccountData` make before they delete its match (`deleteMatchMessages`):
an empty answer from the cache had the match deleted over messages that nothing in the app
looks for once their match has gone, but account deletion and an unmatch asked for again.

`writeJson` returns false when the write did not land, and whether a caller must check it
follows from whether the write can FAIL rather than from taste. A write that GROWS the
stored value can hit the quota, and every one of those is checked and throws — the swipe,
the match, the message, the user document, the report, and the pass `unmatch` records
before it deletes anything — because the Firestore adapter rejects on the same failure and
every caller already has the branch. Reporting an unwritten document as written is how
this adapter managed to announce a match nobody had, send a message it had destroyed, and
confirm a safety report it had not filed. A write that only SHRINKS cannot fail:
`unmatch`'s deletes, `undoSwipe`, `markRead`, `retractReport` and `deleteAccountData`
re-serialise the map they just read with entries removed, with no `await` in between, and a
shorter overwrite lands even on a full origin. `bumpUsage` is the
deliberate exception — it swallows, because the Firestore adapter swallows, and
`store-tests` pins that contract against the emulator.

`listenMessages` in demo mode has no server to push from, so it does both of the things a
browser can: it listens for the `storage` event (another tab in the same profile) and polls a
cheap signature of the thread every 1.5 s (same tab). Callers cannot tell the two adapters apart
but for one mark: a Firestore delivery can carry a message with `pending: true` while the server
has not acknowledged it, and delivers it again unmarked once it has (see the Firestore adapter
above). The demo adapter delivers only messages it has stored, so it never marks one.
`listenMatches`, `listenMatchViews` and `listenLikesReceived` ride the same plumbing, and exist
because the nav badges AND the conversation list were both 20-second polls that re-read every
match and a profile for each of them. They deliver rows and a count — no profiles, because a
badge draws a number — and on Firestore they are `onSnapshot`, which bills its first delivery
and then only what changes. `store-tests/specs/11-live-cost.store.js` measures that.

`listenMatchViews` is the same stream with the faces on: the MatchViews `getMatches`
returns, pushed. It exists separately rather than as an option on `listenMatches` because
the badge's contract — rows, no profiles — is what makes the badge cheap, and one method
that sometimes fetches profiles would make that contract untestable. Two things on a page
want this account's matches, and both go through **one** subscription.

That was first justified as a read saving, and the justification was wrong. Firestore's
client SDK already shares one server target between listeners on *exactly* the same query,
so a second `onSnapshot` on an identical query costs nothing — the store suite's counter
says otherwise only because it tallies per delivered callback, which is the right model for
the first-snapshot-then-changes rule and the wrong one for this case. What the shared hub
earns instead: the property holds by construction rather than by an undocumented client
optimisation that lasts only while the two queries stay byte-identical, and it gives one
error channel, one cached first delivery for a late subscriber, and one refcounted
teardown.

Faces are fetched once per person per page load, and — since the round that measured what
that actually cost — once per person per **five minutes** across page loads too. Every page
here is its own document, so the per-page memo starts empty on every navigation and the same
`discovery/{uid}` was re-read on each one; offline persistence is not enabled, so nothing in
the SDK covered it either and every one of those reads reached the server. `fetchProfiles`
keeps them in `localStorage` instead.

Five minutes is `TOUCH_THROTTLE_MS`, and taking the same number is the design rather than a
coincidence. The cached document is the whole projection, and `matches.js` renders
"Active 4h ago" out of its `lastActiveAt` — so the TTL is not only how stale a name may be,
it is how wrong the activity line may be, and `setLastActive` refreshes that field once per
throttle window, or sooner when a page leaves before its touch is answered or two tabs open
together. A cache may not outlive the interval at which the field it carries is itself
rewritten.

Unlike the shared stream above, this one really is a read saving, which is the whole
difference between the two: there the SDK was already doing it, here nothing was.
`store-tests/specs/15-live-list.store.js` counts the rest, and
`store-tests/specs/17-face-cache.store.js` counts this one — a cold page load at 2N and the
next at N — then spends most of its length on the ways a cache is worse than no cache: an
entry past its window, a clock corrected backwards, a face filed under the wrong uid, an
older stored shape, a cache that is not JSON, storage that is full, and a profile that is
missing and must not be remembered as missing.

Both listeners can now report a failure as well as a value. That is not decoration: before
it, a stream that died left the demo adapter delivering an empty list — telling somebody
with two conversations they had none — while the Firestore adapter delivered nothing at
all, leaving a skeleton on screen. The same fault, and the two adapters lying about it in
opposite directions, inside the one primitive a live list is built on.

A listener's removals are not counted, and that is a billing rule rather than a
simplification: Firestore charges "for a read when a document is removed from the result
set because the document has changed", and in contrast "when a document is deleted, you
are not charged for a read". The client cannot tell the two apart — both arrive as a
`removed` change carrying the document's last known data — but for two of the app's three
live queries its rules can. `swipes` is `allow update: if false`, and a match update must keep
`users` exactly as it was, so neither the likes listener nor the match stream can lose a
document except by deletion. Ending a conversation is therefore delivered and free. The
counter said one read, and one spec stated that as the bill until it was measured against the
pricing page. The third, `listenMessages`, watches a window of a conversation's newest 200
messages, and past 200 each new message pushes the oldest out as a `removed` change for a
document that still exists. That is neither a change (messages cannot be edited) nor a
deletion, so neither quoted sentence settles it, and the counter treats it as free. Nothing
measures `listenMessages` through the counter, so no number in the suite rests on the guess.

Writes are counted too — `harness.countingDb` tallies both halves of the bill now. It bills what Firestore would: a refused write is not a write, so the tally moves
when the promise resolves rather than when the call is made, and a transaction's callback is
replayed on contention, so each attempt buffers its own writes and only the one that
committed is added. Counting where `tx.set` is called reports twenty concurrent bumps as
forty, measured. `store-tests/specs/19-write-cost.store.js` pins a pass at 2, an ordinary
like at 3, a mutual like at 4, a like on a pair already passed at 0, a swipe on a decided
mutual pair that has lost its match at 1 (the match), a message at 2, ending that
one-message conversation at 3 (the like turned into a pass, the message, the match) and
three reads, and a profile save at 2 — with the documents named, because three writes to
the wrong places is also three writes.

The counter follows a reference along each of these routes — a snapshot's `ref`, `docs`,
`forEach` or `docChanges()`, a listener's delivery however the listener was registered, a
transaction's `get`, or what `add()` resolves to — and it once followed only the query `where`
returned. Account deletion reaches each match as `matches.docs[i].ref`, so the
per-match message scan and the match's own delete were billed and invisible: for an account
with one match of two messages, a swipe each way and no filed reports, deletion was 7 writes
and 6 reads. It is 7 writes and 9 reads since round 31: the messages are found under the pair
a like names, before any swipe goes, so that a conversation whose match has already gone is
found too; each match is ended as `unmatch` ends one, its own ref looked under before and
after its delete; and last the account's own messages are asked for wherever they are
stored, for a conversation the other person has left nothing naming. Each of those looks
that finds nothing bills the one read an empty answer costs. That deletion is 10 reads since
round 32, which asks that last look once first as well, before anything goes: it is the one
read that needs an index of its own, and a project whose collection-group index on
`messages.from` is not built refuses it with `failed-precondition`, which, asked only last,
came after everything but the account's two documents had gone. The looks under the pairs
its likes name are a round trip each: measured on the shipped SDK, an account with 150 likes
and no match was 304 reads in 155 queries, where it was 153 reads in 4 before round 31, and
is 305 in 156 with that first look. They went one after another, and since round 32 go eight
at a time, for the same reads: with 20 ms added to each query's answer against the emulator,
that purge took 4.2 s, and takes 0.95 s with that first look (medians of three runs). Nor
does it bill what never reached Firestore — a write the SDK refuses before sending it, or a
read the client's own cache answers. It can count too much as well as too little: a `get()`
of a query a live listener on the same page already holds is counted document by document,
while the SDK can answer it from the listener's target, so such a count is an upper bound.
The ways out it is known to leave open, among them a reference stored as a field's value, a
converter, the database's `app` and `namedQuery`, are listed in `store-tests/harness.js`,
and the store takes none of them.

A transaction's own `tx.get` is counted too, and was not until `specs/20-spend-cost` needed
it. The helper's header had defended that omission on two grounds — that nothing measured
with it used a transaction, and that counting them would move numbers in five specs. The
first was never true: `bumpUsage` is a transaction, so every roll-over and every counted
swipe was paying for a read the tally reported as free. The second had never been executed;
counting them moves no number the suite asserts. The reads go straight to the tally rather
than being buffered per attempt the way the writes are, because the asymmetry is real — a
replayed attempt's writes were never billed, and its reads were.

`listCandidates` is the app's largest read path and was the last one whose bill nothing
counted. It excluded people the viewer had already swiped on by reading the whole swipe
history — `getSwipes(uid)`, one read per swipe ever made, on every deck load, measured at
122 for a fresh account and 321 after two hundred swipes. It now asks by key instead:
swipe ids are derived from the pair, so `swipes where __name__ in [ids]` answers the
question for ten people at a time and a key query bills what it returns with a floor of
one. The cost becomes the account, the pages walked, and one lookup per ten candidates
considered on each page, or part of ten, each billed a read for every swipe it finds or one if it finds none — with the
swipe lookup moved to LAST among the filters, so somebody the mutual age or gender filter
or the distance limit excludes is never asked about. This said the cost stopped depending
on the history. It stopped depending on history the walk no longer reaches; a swipe on
somebody still among the newest, which is where a deck's swipes land, is read again on
every load, measured at 127 fresh and 507 after two hundred such swipes.

Ten, because the ceiling here is the ruleset's rather than Firestore's thirty: the swipes
read rule is evaluated once per value in the list, and 1000 expressions per request is a
hard limit whose overrun is a `permission-denied` naming nothing.
`rules-tests/specs/08-budget.rules.js` measures the cliff (20) and fails if the batch loses
its margin; `store-tests/specs/18-deck-cost.store.js` measures the bill. A refused batch
falls back to one read per person, warns, and still produces a deck.

The other read path was the smallest question in the app, asked constantly. The deck
consults the daily counters twice around every card — `checkBudget(field)` before the spend
and `refreshBudgets()` after it — and every answer comes out of `users/{uid}`. `canSpend`
needed two things from that document, the plan and the counters, and fetched it twice to get
them: once for the plan, then again inside `getUsage`. `refreshBudgets` needs all three
counters, so it called `canSpend` three times in a `Promise.all`. **A like was eight reads of
one document that had not changed between the first and the eighth**; a deck load, which does
the same repaint once and no pre-spend check, was six.

Eight was not a number anybody chose; it is two functions each doing the obvious thing, and
`getUsage` re-reading a document its caller already holds looks like nothing at all in a
diff. The fix is to separate the decision from the fetch: `usageFromUser(uid, user)` takes a
document the caller has, and `spendAnswer(user, usage, field)` is pure. `canSpend` is one
read; `canSpendAll(uid)` answers every field from that same read, and is what the dashboard
calls. **A like is two reads now.** `store-tests/specs/20-spend-cost.store.js` counts them,
and — because a cheaper second opinion is worth nothing — checks that the batch agrees with
the single answer field for field.

Every one of those is a page's own work. The cost every page pays FIRST went uncounted longest,
and it is the one paid most often: each page is its own HTML document with a fresh SDK, so every
navigation resolves the account (one read) and subscribes the nav badge, whose first snapshot
bills every conversation it carries — **`1 + max(1, N)` reads per page load**, before any
page-specific code runs. `store-tests/specs/21-navigation-cost.store.js` pins it as a known cost
rather than a virtue. An account that has switched in-app notifications off does not subscribe
the badge, so its pages do not pay the badge's `max(1, N)`. The fix is a schema change and is
not built: the badge needs only the conversations with something unread, `unread` is a map keyed
by uid, and `users array-contains` plus a range on a per-user map key is not an index anyone can
declare. An `unreadFor` array maintained by `sendMessage` and `markRead` — both already write
the match document, so no extra writes — would let the badge pay for what is unread instead of
for everything. The premium likes listener on top of that paid `1 + 2M` for M people waiting, a
`get` per sender to learn whether it was answered, billed even though a waiting sender's answer
is a document that does not exist; it now goes through `alreadySwiped`, ten at a time, and pays
`M + 1 + ⌈M/10⌉`. Switching in-app notifications or the theme in Settings, or the plan, costs
each other open tab of that browser one read of `users/{uid}` (app.js `accountChanged`, a
`storage` event), so those tabs drop or take up the badge, and put on the theme, without a
reload. A tab taking the badge up subscribes it again, and pays for its first snapshot as a page
load does; nothing is read on focus. A discovery or profile save tells no other tab. The empty
deck's "Check again", and the Retry of a deck that could not load, read `users/{uid}` again
themselves before they rank, one more read a press: against the emulators a press read it three
times, this re-read, `listCandidates`' own and the budgets'. So they rank with the filters as
stored, wherever they were changed, along with the profile's age, gender and place, which the
filters read too because they are mutual, and the block list. The learning stays the page's
own: in demo mode on Premium, with a learning table saved from another tab, "Check again" kept
Maya on top at 60% where a reload put Yuki on top at 58%. "Check again" used to rank with the
copy the page loaded with, and went on saying nobody fits after the filters had been widened,
or the birthdate corrected, in another tab; and a Retry after a "Check again" made with no
connection, whose re-read had failed with it, ranked with that copy again.

Midnight is the part that was not only about reads. The roll-over is persisted, through the
same transaction a bump takes, so three parallel `canSpend` calls each found the same stale
record — in flight together, none of them can see another's reset — and each fired its own
transaction: three contended writes for one midnight, on the first repaint of every day. One
read means one roll-over. Both sides of that are measured in the spec rather than one
asserted and the other remembered.

### Shared semantics

- `recordSwipe(from, to, action, { count })` writes `swipes/{from}_{to}`, and with `count`
  (`'likes'` or `'superLikes'`) that counter in the same write (one transaction in the
  Firestore adapter); if the reciprocal swipe exists and both are positive (`like`/`super`),
  it creates `matches/{sortedPair}` and returns `{ matched: true, matchId }`. Idempotent in
  both adapters. A pair that already has a decision keeps it: no swipe is written and the one
  on record is not overwritten, and the answer adds `existing: true` and the `action` that
  stands, so the deck neither counts nor learns from a swipe that was never recorded (unless
  it is its own retry of a write that came back failed yet landed, or a swipe another page
  stored from this deck's note, which the answer marks `replayed`). The match check still
  runs on the decision that stands, so a mutual pair whose match document is missing gets it
  then. A conversation `unmatch` has ended is not such a pair, since it records the ender's
  pass in place of their like (one ended before it did so still has both likes). When that
  match check fails, the rejection is marked `swipeStored` and carries the same `existing`
  and `action`, so the deck treats it the same way: it says which decision stands, neither
  counts nor teaches the swipe, and adds that the match could not be checked, without the
  "Saved" it says only of a swipe it wrote.
- `reconcileMatches(uid)` finishes a match check that was started and never answered. It
  first stores the swipes a deck noted and left before storing them (`finishOwedSwipes`),
  counted only on the day they were made, with their match checks. The facade notes the pair
  in `localStorage` before calling the adapter, whatever key was pressed (a pass on a pair
  whose like already stands runs the match check too), clears the note on any settled
  outcome, and keeps it only for a rejection that says the swipe itself, or a decision
  already on record, landed; `app.js` drains the log once per page. It is a note rather than
  a sweep because `unmatch` used to leave both likes behind, so a mutual like with no match
  document is indistinguishable from a conversation ended that way — a sweep would reopen
  every one of those. Costs three reads and one write per repair, and nothing at all when
  nothing is owed. Device-local: it finishes what that browser began.
- `undoSwipe` deletes the swipe, and refuses — `{ ok: false, reason: 'matched' }`, nothing
  deleted — when the pair already have a match. A match is two people's: the other side can
  have read it and written into it, so one of them pressing rewind may not take it away. The
  dashboard checks too, from the `matched` flag on its history entry, but that flag is
  stamped when the swipe is written and is blind to a reciprocal like arriving afterwards,
  which is the ordinary case. The Firebase adapter reads and deletes in one transaction, so
  a like landing between the read and the delete is caught on the replay rather than missed.
  Undoing a swipe that is already gone, for a pair with no match, answers `{ ok: true }` in
  both adapters: `firestore.rules` allows its author to delete a missing swipe, as it
  allows them to read one, and
  `store-tests/specs/08-conversation.store.js` undoes the same swipe twice against the real
  rules.
- `unmatch(matchId, uid)`, given the participant asking, first turns their swipe on the other
  person into a pass, then deletes the match and its messages. In the Firestore adapter the
  pass is one write: `firestore.rules` lets a swipe's author turn it into a pass and change
  nothing else, so a page closed part-way can no longer leave no swipe under a live match,
  which put the person back in the ender's deck and likes list (the spec cuts an unmatch off
  after its first write). The messages go before the match, so that a read the server does
  not answer leaves the conversation whole for a retry, and again after it: deleting the match
  is what refuses anything new under it, and a reply stored between the first look and that
  delete was left under the deleted match, 14 replies in 42 sent 13 to 27 ms into an unmatch.
  The second look takes it, which `firestore.rules` allows because a message's read and delete
  rules prove membership from the match id, which names the pair, rather than from the match
  document; a message's create still needs the match, so nothing arrives after that look. That
  look cannot fail the unmatch, since the match has already gone: one the server does not
  answer is warned about and the unmatch resolves as removed, and an unmatch asked for again
  once the match has gone looks under the pair once more, two reads when nothing is left (the
  match, and that look). A delete of the match refused because the other person's end deleted
  it first is followed by a read of the match: gone on the server, the unmatch answers as one
  asked for once the match has gone (`{ ok: true, removed: false }`), so the slower of two
  people ending a conversation at once still ends it and saves its block
  (`store-tests/specs/08-conversation.store.js`, sections 11 and 12); an answer from the cache
  leaves the refusal standing. A reply whose match goes after it is stored and before its
  sender reads the match back is taken back by `sendMessage`, which then rejects, so the page
  gives the words back rather than say "Message sent." With a pass on record the pair is no
  longer mutual, so none of these brings the conversation back: either person's stale deck
  tab, a pending-match note on another device, or the other person writing the match document
  directly (`store-tests/specs/08-conversation.store.js` runs each under the real rules).
  Only the ender can bring it back: by taking the pass back (`undoSwipe`) and liking again,
  or by writing the match document directly, which the create rule still allows them because
  the other person's like stands. The swipe goes first so that a failure after it leaves the
  conversation whole for a retry. Ending a one-message conversation is three writes and three
  reads: the pass, the message and the match; the match, the message and the second look
  (`store-tests/specs/19-write-cost.store.js`). A conversation ended before `unmatch` did this
  still has both likes under it. A consequence: once the ender pauses, the other person can
  no longer read their face, so Settings names a report the other person filed about them
  "an account you can no longer see", as it names any account it cannot read.
- `getUsage` auto-resets when `usage.date` is before today, so daily limits need no scheduler.
  A record dated up to a day after the device's own day is another device's later day on the
  same account (a laptop on UTC while a phone in New York is still on the evening before), and
  the device behind spends against it as it stands, reads and bumps alike, rather than zeroing
  it (`USAGE_DAYS_AHEAD`, `usageCurrent`). Further ahead than that, or not a calendar day, the
  record resets as it did.
- `canSpend(uid, field)` returns `{ allowed, remaining, limit, plan }` by reading the plan
  limits out of `ZC.config`, and is called *before* every spend. `canSpendAll(uid)` returns
  one of those per counter from a **single** read of `users/{uid}`, which is what the deck
  uses to repaint the hint, the banner and the buttons together; both go through the same
  pure `spendAnswer`, so they cannot give different answers for the same field. Asked with
  `{ day: true }`, both also say which day their answers are for, the device's own or the
  later one it spends against, and the deck's limit banner counts down to the end of that
  day, from whichever of the two read the likes budget on screen.
- `touchActive` is throttled to one answered *touch* per five minutes **across page loads**
  — and a touch is TWO writes, not one: `setLastActive` stamps `users/{uid}` and then
  `discovery/{uid}`, because the projection carries `lastActiveAt` too and every other deck
  ranks on it. The `discovery/{uid}` update also carries `profile.age` as the device's date
  gives it, on every touch rather than only after a birthday; that is still two writes and
  no read (`store-tests/specs/06-projection-order.store.js`).
  `store-tests/specs/03-writes.store.js` executes the timing, and
  `specs/21-navigation-cost.store.js` the count. This used to hand the count to
  `specs/19-write-cost.store.js`, which has never called `touchActive` — so "two writes" was
  a sentence until it was moved somewhere that runs it. The throttle exists because
  `lastActiveAt` feeds the activity score but is not worth a write per navigation. It is
  called on every auth resolution and on every page that resolves a user, so without the
  throttle every navigation would write both documents, and more than once.
  "Across page loads" is the load-bearing part and was not true until it was measured:
  the last-write times lived in a module-level object, and every page here is its own
  HTML document, so each navigation started with an empty map and wrote again. The bound
  held only within a single page — the one case it was not needed for. They live in
  `localStorage` now (`zc.lastTouch`), with the in-memory copy kept as a fallback for a
  browser that has storage disabled, where a throttle that cannot remember should still
  hold within the page rather than disappear.
  Storage disabled is not the only way it fails, and the other way was the one that
  mattered: an origin at its quota can still be READ, so the stored map parsed, the
  fallback was never consulted, and every touch wrote again. The in-memory copy is merged
  in — later stamp per uid wins — but only after a write has actually failed, so storage
  stays authoritative whenever it works. A stamp in the future is refused as "inside the
  window" too: a fast device clock would otherwise wedge the account until real time
  caught up, with the projection every other deck ranks it by reading as maximally fresh.
  The stamp is saved once Firestore has answered both writes of the touch, not as it goes
  out. Saved first, it outlived every touch a page left before its writes were answered: the
  sign-in page leaves as soon as the sign-in resolves, so the `discovery/{uid}` write, sent
  only once the first is acknowledged, never went out from it against the emulators, and
  went out and was cut off with the page with 150 ms of latency added; the deck it went to,
  and every page for five minutes after, was inside the window, while other decks walked and
  ranked the account by its last session's date. A refusal is an answer, and keeps the
  stamp: a write the rules refuse would be refused again on every page. While a touch is
  out, another on the same page answers false instead, since every page asks four times at
  once, but only inside the five minutes, as the stamp does. A touch sent with the browser
  offline is out until the connection comes back. While the touch out held back every other
  for as long as it was out, the deck opened offline and back after 390 s answered its two
  asks on coming back false and wrote the time it opened, 390.5 s before, to both documents,
  three runs out of three; a touch asked five minutes or more after the one out now goes out
  behind it, and that deck's documents ended with the time it came back, two runs out of
  two, as when the stamp was saved first. `e2e/specs/10-firebase.e2e.js` signs in through
  the form to pin the first, with the sign-in page's writes held, and with only its
  `discovery/{uid}` write held, which a stamp saved on the first answer fails;
  `specs/21-navigation-cost.store.js` counts the second, and with the connection gone asks
  again six minutes after a touch still out, 4 min 59 s after that, and with the clock set
  back behind it.
  The price is a touch on the next page after every page that leaves before its touch is
  answered: a sign-in is three writes against the emulators (`users/{uid}` from the sign-in
  page, both documents from the deck), and was four with 150 or 400 ms of latency added,
  where the sign-in page had sent both; two tabs opened together were a touch each, four
  writes, two runs out of two, as they were before in one run of two. A page back after more
  than five minutes offline with a touch out writes both documents twice, four writes, as
  before.
  Failing to store the stamp is never reported to the user — in Firebase mode nothing
  about the account is in `localStorage`, so "changes will not be saved" would be false,
  and this is the one write in the app designed to be droppable.
  `store-tests/specs/03-writes.store.js` executes all of it: the second touch must not
  write, a touch after the window must — which pins the five minutes rather than merely
  "some throttle" — ageing the *stored* stamp must change the answer, which is what a
  fresh page with fresh memory and the same storage actually does, three touches on a
  readable-but-full origin must be one write, and none of it may say anything to the user.
  `tests/data-store.test.js` covers the clock, which needs no emulator.

---

## 6. The matching engine

`matching-engine.js` is the only file with a dual export, so the same source runs in the
browser and under `node --test`:

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ZC = root.ZC || {}; root.ZC.matching = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () { /* ... */ });
```

Constraints that make it testable: **no I/O, no DOM, no `Date.now()` inside scoring.** The
current time is passed in via `opts.now`, so a test can pin the activity component to an exact
value and a golden score never rots.

The pipeline, once per deck load:

```
listCandidates ──▶ buildCorpus(profiles) ──▶ rankCandidates(me, candidates, opts)
                        (idf table)                │
                                                   ├─ hard filters, first hit wins
                                                   ├─ 7 component scores, each 0..1
                                                   ├─ weighted sum -> 0..100
                                                   ├─ reasons (max 4, by strength)
                                                   └─ sort: score desc,
                                                            lastActiveAt desc,
                                                            uid asc
```

The tie-break chain is total and deterministic — no `Math.random`, no insertion-order
dependence — so the same deck renders in the same order on every device. `opts.adaptive`
(premium only) enables the learned `affinity` term; when it is off the term is dropped and the
remaining weights are renormalised to sum to 1 rather than scored as zero.

`updateLearning(learning, candidate, action, opts)` is pure and returns a new object. With an
interest table that holds anything (`opts.tagIndex`, else `ZC.INTEREST_BY_SLUG`) it learns only
the tags the table holds, and drops any other key the previous map held. The caller persists it
through `ZC.store.saveLearning` after the swipe animation, never blocking the UI on the write.
Not `updateUser`, which is what this said and what the deck used to do — that spent a
transaction on a value already final, rewrote the whole user document, and republished
`discovery/{uid}` to mirror a field the projection has never carried. It also raced the usage
bump's own transaction on the same document, so one of the two came back `FAILED_PRECONDITION`
on every single like; the SDK replayed it and the data was always right, which is why it went
unnoticed. `saveLearning` is one field write, no read, nothing to lose.

What it writes is built on the table as stored, not on the copy the page loaded with. The deck
re-reads `users/{uid}` after every swipe for its budgets anyway (`canSpendAll`), so that read now
comes before the learning save, with `{ learning: true }` asking it to hand the stored table back
too, and the swipe is folded into that. Built on the loaded copy, a deck opened before another
tab's or device's swipes saved over them: their likes and interest updates were gone on its next
swipe. The cost is unchanged, one read and one write a swipe. Two saves landing in the moment
between one deck's read and its write can still lose one of them.

Weights, component formulas and the reason thresholds are documented in the
[README](../README.md#how-the-matching-engine-works).

---

## 7. Pages and the shell

`app.js` runs on every page. It mounts the toast host, applies the saved theme to
`<html data-theme>` (`theme-boot.js` has already set it from `<head>`, because `app.js` runs
after the first paint), renders the shared nav and bottom tab bar, wires sign-out, and keeps the
unread badges live through `ZC.store.listenMatches` — plus `listenLikesReceived` on the premium
plan — held by `syncBadgeListeners()` and released by `stopBadgePolling()`. On Firestore those
are `onSnapshot` streams that bill their first delivery and then only what changes; in demo mode
they ride the store's shared 1.5 s storage poll. Until the first auth state is known, the
header is the brand alone: a session Firebase is still restoring is never shown the guest's
"Sign in", and in Firebase mode a guest also sees the brand alone until Firebase reports, at
most until `auth.js`'s 8-second backstop.

This section used to describe a 20-second badge poll gated on `document.visibilityState`, "so a
backgrounded tab costs nothing". Both halves are gone: §6 was updated when the listeners landed
and §7 was edited around and left contradicting it. The visibility claim would not hold now in
either mode — a snapshot stream re-bills its first delivery on every reconnect, and the demo
poll has no visibility gate at all.

`matches.js` is the other listener holder, and until recently was the reason this whole section
was only half true: it kept a 20-second `getMatches` poll of its own long after the badges had
moved. It now subscribes with `listenMatchViews`, through the same shared stream `app.js` uses,
and holds `listStop` until a `pagehide` that unloads the page; a stream that died lets go of
it, and `visibilitychange`, `focus` and a restore's `pageshow` take it again. The `pageshow`
handler is the one this app did not have anywhere: a document restored from the back-forward
cache re-runs none of the boot path, and the poll was quietly covering for that. A `pagehide`
that puts the page in the cache (`persisted`) keeps the list and the open conversation's
listener, and the restore leaves both alone. Dropped there and opened again, they were new
queries with nothing to resume from, as the SDK holds what a listener read in memory only:
round 31 measured 203 reads for a Back from Profile to a conversation of 200 messages, where a
load costs 211, and 4 with both kept, the one message written meanwhile among them. Keeping
them kept the page out of the cache no more than dropping them did: with the browser suite's
proxy holding the Listen channel open for up to 600 s, where the suite closes it after 5 s,
Chrome handed the page back after 30 s away and evicted it after 70 s either way.

A stream that DIED and one that is merely SLOW are handled differently, and conflating them
cost the page its own recovery: the store reports a death once and the stream is over, so the
page releases its handle and a return to the tab can open a fresh one — holding a dead
subscription made `subscribeList` a no-op forever and left the retry button as the only way
back from a failure a reconnect may already have fixed. A slow first delivery keeps the
handle, because that stream is alive and a second one would be stacked on top of it.
The subscription is deliberately NOT gated on visibility — an idle listener costs nothing, and
each detach and re-attach pays a fresh first delivery.

Because the list arrives rather than being fetched, the first delivery is also where the page
resolves `?m=`. Doing it any earlier resolves a deep link against a list that has not come, finds
nothing, and clears the URL with nothing left to retry.

Page guards live in `auth.js` and run first in each controller:

| Guard | Behaviour |
| --- | --- |
| `requireAuth()` | Redirects to `auth.html` (preserving `?next=`) and never resolves when signed out. Once it has resolved, the page also leaves for `auth.html?next=…` if another tab signs out or signs in as someone else — as soon as the new account's uid is known, not after its profile loads. The page's own sign-out (`ZC.auth.signOut`, which sets the same mark itself) and account deletion (`endingSession()`) mark the session as ending here first, so they are not mistaken for that. The mark is lifted when the back-forward cache hands the page back (a `pageshow` with `persisted` set), and the session is read again then: the stored demo session, or the SDK's `currentUser`. So a page that Back brings back after its own Sign out, or after somebody else has signed in, also leaves for `auth.html?next=…`, and stops the page scripts' own `pageshow` handlers on its way out. Every navigation `auth.js` makes goes through `leaveTo`, which first fires a `zc:leaving` event on `window`, and `app.js` fires the same before its Sign out leaves; `matches.js` drops its "a message is still sending" `beforeunload` question on it, `profile.js` stops asking its unsaved-changes question, and `settings.js` stops asking its own, about a display name or a discovery change its Save button has not stored, and drops the question it asks from the moment a deletion's prompt is answered (for a provider's popup, from the moment the popup is asked for) until the deletion has finished or stopped, so none of them holds a page whose session has ended. A deletion prompt that Firebase refuses in a way that can mean the account has gone is asked about through `leaveIfGone(uid, word)`: it holds the guard back while Firebase is asked, and when the account has gone, or been disabled, the page leaves once, for `auth.html?ended=<word>&next=…`, whose status line says why. A sentence the page wrote itself was on screen only until the sign-in page came up, 13 to 19 ms. The word picks one of three fixed sentences, so a link can bring up nothing else; the third, for a disabled account whose deletion this browser began and did not see finish (`settings.js` keeps the note), says that nothing more was deleted and that the deletion that did not finish may already have removed some of the data, where the first says nothing was deleted; and drawing the sign-in page takes it out of the address, so a reload does not say it again. An account that is still there lets the guard go again, and a sign-out made in another tab meanwhile is followed then. The hold is kept apart from the mark the page's own sign-out sets: it used to be that mark, put back as found once Firebase answered, which wiped out the mark of a Sign out pressed meanwhile and sent the page to the sign-in page instead of the landing page. A Sign out pressed while Firebase is asked now keeps its way to the landing page whatever the answer, an account found gone included, and `settings.js` says nothing of the refusal on a page the app has said `zc:leaving` on. |
| `requireGuest()` | The inverse, for `auth.html`. |
| `requireProfile()` | `requireAuth` plus a redirect to `profile.html?onboarding=1&next=<this page>` when the profile is incomplete. "Start matching" then goes on to `resolveNext('dashboard.html')`: the page that was asked for, or the deck when there is none or it is unsafe. A profile that could not be read is not an incomplete one, and is never sent to onboarding. The guard waits for the read that replaces it: one already out, or, with the browser offline, the one auth.js starts on the `online` event. With the browser online and no read out, it rejects, for the page to show its own error. A second read that fails too ends the same way, unless the connection has gone again. |

Because these never resolve on the redirect path, a controller can safely `await` one and then
assume it has a user document.

Cross-page state travels in the URL, not in globals: `matches.html?m=<matchId>&draft=<text>`,
`profile.html?onboarding=1&next=…`, `auth.html?mode=signup&next=…`, `auth.html?ended=…&next=…`. A `next` is only ever
followed through `safePath`, which keeps it on this site. A `draft` only ever goes into the box
of the conversation its `m` names: when that conversation is not in the list's first delivery,
the page says so and drops the draft with the `m`, and a list that fails before it delivers
keeps both for the next first delivery: its Try again's, or, when the tab is shown again, the
new stream's. `history.replaceState` keeps the match id current without adding history entries.

---

## 8. Rendering rules

- **Text in, text out.** Every string that came from a user or the seed file is inserted with
  `textContent` — in practice `ZC.util.el(tag, { text })`. `el()` has **no** `html` option.
  There was one — `node.innerHTML = String(p.html)`, documented as "TRUSTED markup only" and
  never passed by anything in the repository — and this section used to describe it as
  existing and safe. That is the worst shape a sink can have: the one line that can inject
  markup, in the helper every page builds every node with, kept alive by a comment asking
  the next reader to be careful. A rule nobody can break beats a rule everybody is asked to
  remember, so the line is gone, `tests/injection.test.js` fails the build if it or any
  relative comes back, and `html` survives only in `DOM_PROP_KEYS` so that passing it is
  inert rather than becoming a stray attribute.
- **No inline styles.** `tests/static.test.js` fails any `style="…"` in a page's markup, so
  anything dynamic (the compatibility ring's `--pct`, a drag transform, a completeness bar's
  width) is set with `el.style.setProperty(...)`. That is this project's rule, not the CSP's:
  the shipped `style-src 'self' 'unsafe-inline'` would allow a style attribute, and a CSSOM
  write is not governed by `style-src` at all.
- **No inline scripts or `on*` handlers.** All behaviour is wired with `addEventListener` in
  the page controller.
- **Skeletons, not spinners, for content — and in the place the content will take.** A
  skeleton only stops a jump if nothing painted around it moves when the content lands, and
  this said so for two pages it was untrue of. The matches page drew its skeleton inside the
  conversations card, and the new-matches strip then appeared above that card and dropped it
  228px (a layout shift of 0.16 on a phone); the skeleton is its own card now, standing in
  for the cards after it, and they replace it in one frame. The stylesheet holds them back
  (`.list-skeleton:not(.hidden) ~ .list-after-load`), not a `hidden` class for `matches.js`
  to lift: a page and its scripts can come from two deploys, and a card the previous script
  did not know to reveal stayed hidden with every conversation in it. Hosting serves scripts
  `no-cache` now, which closes that window there for every load but a Back with no service
  worker in control (DEPLOY.md, section 6); GitHub Pages caches every file for ten minutes
  and cannot be told otherwise. The plans page started today's usage empty above the plan
  cards and their switch buttons (0.17); it arrives with placeholder rows in the shape
  `subscription.js` draws, which `tests/static.test.js` holds to `USAGE_ROWS`, and
  `.usage-row` keeps a row without a meter — Premium's unlimited ones — as tall as one with,
  and a read that fails keeps the list's height under its one line of explanation;
  `11-subscription` measures all three. `e2e/specs/06-layout.e2e.js` lets every signed-in
  page finish loading and holds the total to under 0.1, Core Web Vitals' "good". What is left
  is the plan summary growing from its one-line "Loading" to its full sentence, and on
  Premium the plan cards restyling for the current plan — 0.008 to 0.04 depending on plan and
  screen — which only knowing the plan before it is read could avoid.
- **The shared header has its room before it exists.** `app.js` builds the nav on
  `DOMContentLoaded`, so a page's first paint has nothing above `<main>`, and the nav's
  arrival used to push the whole page down by its own height. Until it is there, `style.css`
  gives `<main>` a top margin of exactly that height — `--nav-h` plus the nav's 1px border —
  so the hand-over moves nothing; a browser without `:has()` drops the rule and keeps the old
  jump. `e2e/specs/06-layout.e2e.js` adds up the layout shift on `<main>` across the five
  signed-in pages, at both viewports.
- **Every async call is wrapped.** A failure shows a toast and leaves a usable screen. There
  are no unhandled rejections and no blank states.

The design system is two files: `style.css` (tokens, layout, forms, buttons, nav) and
`components.css` (deck, chat, plans, overlays). Dark mode is expressed both as
`@media (prefers-color-scheme: dark)` and `:root[data-theme="dark"]`, with
`:root[data-theme="light"]` forcing light — the explicit attribute always wins over the OS.
`tests/static.test.js` fails if markup uses a class the CSS never defines.

---

## 9. Testing layers

| Layer | Where | What it protects |
| --- | --- | --- |
| Pure logic | `tests/matching-engine.test.js` | The engine's filters, formulas, learning and ordering — the part that would be hardest to debug from the UI. |
| Storage | `tests/data-store.test.js` | The demo adapter loaded for real against a `localStorage` shim: seeding, merge semantics, swipes and matches, messaging, usage limits, reports, export/import. |
| Data | `tests/seed.test.js` | The bundled cast matches the data model, and the generated bundle matches its JSON source. |
| Markup | `tests/static.test.js` | Dead links, script order, CSP violations, undefined classes, missing head tags. |
| Flows | `e2e/specs/*.e2e.js` | What only exists in a DOM: sign-in, the deck and its keyboard, the match burst, chat persistence, reports, deletion, the phone layout, offline navigation. |
| Trust boundary | `rules-tests/specs/*.rules.js` | `firestore.rules` executed against the emulator: who can read what, the closed discovery projection, the reciprocal-like proof, the append-only chat, the bounded report queue, and the catch-all deny. |

The table names four of them; `tests/` holds twenty-one, and all twenty-one `tests/` suites run on
`node --test` with no dependencies, which is what keeps the `verify` job down to a checkout, a
Node set-up and three commands — `npm run check:seed`, `npm test`, and `npm run check:claims`,
which runs the suite a second time to read its total back — no install step, and it finishes
in seconds. That short job is run three times, over a `node: ['20', '22', '24']` matrix,
because a single pinned version once hid a breakage: the runner stopped matching a positional
`tests/` directory argument after Node 20, so `npm test` ran zero tests on newer runtimes
while CI stayed green. 24 is there because from Node 23 the runner's default reporter is no
longer TAP, which `npm run check:claims` reads; 20 because it is the oldest Node
`package.json` admits.

The two layers that need real infrastructure are deliberately kept out of that job. Their
specs live in `e2e/` and `rules-tests/`, not `tests/`, so `node --test` never discovers
them, and CI drives each from its own job that installs what it needs — Playwright and
Chromium, or the Firestore emulator — into the runner's temp directory. Neither is ever a
dependency of this repo; see [`e2e/README.md`](../e2e/README.md) and
[`rules-tests/README.md`](../rules-tests/README.md).

The trust-boundary layer exists because `firestore.rules` is the only server-side security
here, so every privacy guarantee in the README rests on it. Reviewing it is not the same as
running it: the suite asserts the attacks each rule exists to stop — reading another
account's document, smuggling a private field into the public projection, minting a match
with someone who never liked you, probing whether a report about you exists.

---

## 10. What is deliberately absent

- **No Cloud Functions.** Matching, match creation and limit enforcement all happen on the
  client. This is the central trade-off of the project; see the README's Limitations.
- **No Cloud Storage.** Photos are generated SVG data URIs or pasted `https://` URLs.
- **No bundler, transpiler, linter or framework.** The dependency count is zero and the
  install step does not exist.
- **No analytics, trackers or third-party scripts.** `connect-src` in the CSP lists Google's
  identity and Firestore endpoints and nothing else.

These are about the matching demo. The companions do have a server, for the reasons at the top of
[SERVER.md](SERVER.md), and it counts the steps people take without keeping their words.

---

## 11. The companions' pages

They share `style.css`, `utils.js` and the loader with the demo, and nothing else: no Firebase, no
seed, no store, no matching engine, no accounts in the browser. Each loads `theme-boot.js` in its
`<head>`, and at the end of its body:

```text
utils.js, api.js, shell.js, [photos.js], <page>.js
```

| File | Attaches | Responsibility |
| --- | --- | --- |
| `api.js` | `ZC.api` | The only file that talks to the server. Holds this browser's token, and turns a refused answer into a sentence. An email that joins the waiting list before there is a token is remembered, and sent once more when there is one, so that it belongs to somebody who can delete it. |
| `shell.js` | `ZC.shell` | Header, tab bar, footer, a companion's face, the one-tap start, the offer of a bigger plan. |
| `landing.js`, `browse.js`, `companion.js`, `chat.js`, `create.js`, `account.js`, `owner.js` | — | One controller per page. |

- **The page draws and the server decides.** A plan, an allowance, a memory or a price on the page
  is always the server's last answer. Nothing is worked out in the browser and sent back.
- **Pages that can be read without JavaScript are written without it.** `npm run build:companions`
  puts all 31 companions into the front page, the browse page and a page each, so search engines
  and link previews see them, and scripts only add to what is there.
- **A page in a folder works like one at the top.** `companions/<uid>.html` is a level down, so
  every address goes through `ZC.shell.url()`, which keeps the site working under a project
  subpath too. There the pages open and the chat says the server cannot be reached.
- **The service worker never touches `/api/`.** With no connection the pages open from its cache
  and a message typed into one stays in its box.
- **A companion is always labelled.** `ZC.shell.label()` draws "AI character" beside a name, and
  `tests/companions.test.js` and `e2e/specs/15-companions.e2e.js` look for it.
