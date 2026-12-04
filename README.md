# Solik Admin

A zero-build static dashboard for Solik: product analytics (GA4 / Firebase Analytics),
crash health (Crashlytics → BigQuery) and the health of the public Solik API. No server of
our own: the page signs you in with Google in the browser and calls Google's APIs with **your**
token. It holds no keys, so it can live in a public repo.

- **Source of truth:** this folder (`olik-sal-web/admin/`). The public repo
  `Recordsmen/solik-admin` is only a published copy (see [Publish](#publish)).

## Files

| File | What it does |
|------|--------------|
| `index.html` | Layout: top bar, filters, card host |
| `config.js` | OAuth client ID, GA4 property, BigQuery tables, API base, console links. Public values only |
| `sources.js` | GA4 Data API + BigQuery queries, the public API loader → one `MODEL` object (shape documented at the top), and the moderation API calls for the Shops card |
| `app.js` | Filters, Google sign-in, demo mode, rendering of every card |
| `demo-data.json` | Fake numbers for the **Demo data** switch (30 days per platform, scaled to the range; fake server ages; invented shops for the Shops card) |
| `styles.css` | Solik look: basil green on warm paper, ink, Rubik; light and dark |
| `publish.sh` | Copies this folder into a fresh clone of the Pages repo and pushes |

## Run locally

Google sign-in and `fetch("demo-data.json")` need http, not `file://`:

```bash
python3 -m http.server 8792 --directory admin
```

Open http://localhost:8792. Demo data works at once, without any setup. Real sign-in from
localhost needs `http://localhost:8792` in the OAuth client's authorized JavaScript origins.

## Cards

- **Server & data** (no sign-in): `/health` status, version and database; number of regions;
  newest and oldest data age; a table per region (stores, chains, bundle size, data age).
  Data older than `staleAfterHours` (26 h) is red.
- **Shops** (open market P2 S4; its own sign-in, see [Shops card](#shops-card)): the moderation queue — tabs Waiting
  (`SUBMITTED`), Active, Rejected and blocked, Drafts, and Price checks (P5 S2, read only); per row the sign, kind, city, date, the registry's hint
  (data.gov.il answer and name match) and flags (possible duplicate, missing fields, owner consent pending). A row
  opens the application: legal name, a company's number (a sole proprietor's is never stored), contact, branches with an
  OpenStreetMap link, registry snapshots, publication status, the account log. Actions: **Approve** (evidence: visit,
  certificate, call-back), **Reject** (reason code), **Block** (type the id to confirm). Nothing else.
- **Top line:** active users, new users, Solik events (only the events in `docs/analytics.md`),
  crash-free users (both platforms).
- **Funnel:** onboarded → searched → added to basket → plan generated → plan chosen → trip
  started → trip completed (users per step, open funnel).
- **Basket adds by source**, **Plans chosen by type**, **Recipes** (opened / added to basket / saved).
- **Deals opened and added:** top 10 chains, with add rate.
- **Price alerts** (follows by kind, unfollows), **Sync** (sign-ins by provider, accounts deleted).
- **Sharing** (product, basket, list, shared list opened; list modes), **App versions**.
- **Stock and not-on-shelf reports**, **App languages**, **Countries**.
- **Crashes** per platform (versions and top issues), **Store numbers** (App Store and Play: not connected, see below).

Since app 1.1.1 (decision 57) basic statistics come from every user: Firebase's own events (installs, sessions,
versions, countries) and the main path (the Funnel and Plans cards, basket adds). Every other card (deals, recipes, price
alerts, sharing, sync, stock reports) misses users who turned Settings → Privacy → Detailed usage statistics off; it is on
by default. Builds before 1.1.1 sent analytics only after an opt-in. The page says so in the Top line card.

## Setup (Google Cloud project `olik-sal`, once)

**Done on 28.11.2026:** the three APIs are on; OAuth web client "Solik Admin" (origins
`https://recordsmen.github.io`, `http://localhost:8792`) is in `config.js`; Google Analytics is linked
to Firebase (property `olik-sal`, id 566172116, account "Default Account for Firebase"); Crashlytics →
BigQuery export is on (sandbox, region US; tables appear after the first daily export); the event
dimensions `source`, `type`, `chain`, `kind`, `mode`, `provider` are registered (they fill from 28.11).
The project's consent screen is the app's own (Google sign-in in Solik): **In production**, External —
do not switch it to Testing, that would break sign-in in the app. The admin's scopes are unverified
sensitive scopes, so signing in shows Google's "unverified app" screen; the 100-user cap is plenty for
the owners.

Project number `833396243885`. Solik's Android and iOS app id is `com.olikbobik.sal`.

1. **APIs** in project `olik-sal`: Google Analytics Data API, Google Analytics Admin API, BigQuery API.
2. **Google Auth Platform** (Cloud console → Google Auth Platform): app "Solik Admin", audience
   **External**, publishing status **Testing**, test users = the owner Google accounts. Only test
   users can sign in. Testing mode shows an "unverified app" screen; that's expected.
3. **OAuth client**: type *Web application*, authorized JavaScript origins
   `https://recordsmen.github.io` and `http://localhost:8792`. Put its client ID into
   `config.js` → `clientId`. No client secret is used. Until this is done, Sign in shows
   "OAuth client not set up yet — see README Setup"; demo data still works.
4. **Google Analytics linked to Firebase:** Firebase → Project settings → Integrations →
   Google Analytics, for project `olik-sal`. `ga4PropertyId` in `config.js` can stay empty: at
   sign-in the page finds the property whose Firebase link is project `833396243885`.
5. **GA4 custom dimensions** (GA4 → Admin → Data display → Custom definitions). Without them the
   Data API can't group by event parameters, and the affected card says which one is missing.
   Dimensions only fill from the day they are registered.

   | Scope | Dimension = parameter / user property | Used by |
   |-------|---------------------------------------|---------|
   | Event | `source` | basket adds, stock reports |
   | Event | `type` | plans chosen |
   | Event | `chain` | deals, not on shelf |
   | Event | `kind` | price alerts |
   | Event | `mode` | shared list modes |
   | Event | `provider` | sync sign-ins |
   | User  | `app_language` | App languages |
   | User  | `qa` | optional: test devices flagged by the app |

   `app_language` is not set by the app yet (it is not in `docs/analytics.md`). Until the app
   sends it as a user property, the App languages card shows the "Register GA4 custom dimension"
   message.
6. **Crashlytics → BigQuery:** Firebase console → Project settings → Integrations → BigQuery →
   Crashlytics on (daily export). Tables `firebase_crashlytics.com_olikbobik_sal_ANDROID` and
   `com_olikbobik_sal_IOS` appear after the first exported event; until then the Crashes card
   says so.

### Scopes

| Scope | Why |
|-------|-----|
| `email` | Show who is signed in |
| `analytics.readonly` | GA4 Data API reports + Admin API property lookup |
| `bigquery.readonly` | Run read-only queries on the Crashlytics export |

The token lives in this tab's `sessionStorage` for up to an hour; **Sign out** revokes it.
Your Google account needs access to the GA4 property and the BigQuery dataset.

## Server card and CORS

The card reads `https://sal-api.oliksplit.app/health` and `/v1/regions` straight from the
browser. The API names this page's origin in `Access-Control-Allow-Origin` for exactly these two
routes (`server/.../web/AdminCors.kt`: `https://recordsmen.github.io` and `http://localhost:8792`); a
server older than that change answers without the header, and the card shows "Couldn't load" with
links to the two JSON URLs. Demo mode uses fake server data and never calls the API.

## Shops card

The moderation queue of shop applications (open market P2, decisions 67 and 68). It is the one card that writes:

- **Sign-in.** The card has its own "Sign in with Google" button: Google Identity Services gives the page an **ID
  token** of the same OAuth client (`config.js` → `clientId`), with only `openid email profile` — no new scope, no
  key, no client secret. The page sends it as `Authorization: Bearer …` to `https://sal-api.oliksplit.app/v1/admin/shops…`.
  The token lives in this tab's `sessionStorage` for its hour; then the card asks again. "sign out" in the card (or
  the top bar's Sign out) forgets it.
- **What the server checks** (`server/.../shops/account/OperatorAuth.kt`): Google's signature, issuer, `aud` = the
  admin's client id (`SAL_OPERATOR_GOOGLE_CLIENT_ID`, default the id in `config.js`), times, `email_verified`, and the
  email in `SAL_OPERATOR_EMAILS`. Anyone else gets the same `401`. Empty `SAL_OPERATOR_EMAILS` → the API doesn't exist
  (`404`) and the card says so. CORS: only `SAL_ADMIN_ORIGINS` (default `https://recordsmen.github.io`,
  `http://localhost:8792`); another page's request is refused with `403 origin`.
- **Only three actions** (decision 67 (з)): approve, reject, block. Publishing, unblocking, deleting, invites and new
  shops stay commands on the laptop (`server shop-accounts …`, `server shops …`), so a stolen Google session or a
  changed Pages repo can at worst approve, reject or block an application. Each action is a row in the account's log
  with the operator's email.
- **Price checks** (tab, open market P5 S2): the checks of the shops' prices the server created by itself or the
  operator by command — "Due" (the operator's open tasks), "Open", "All"; a row opens the task: why, sample and
  thresholds, the items (the list's price of an item stays hidden until it is answered), what was written to the
  branch, the shop's notices, the branch's other checks, and the command to run. **Read only** (decision 69 (а)):
  `GET /v1/admin/checks…`; creating, recording and closing a check stay `server price-check` on the laptop.
- **Reports** (tab, open market P8 S4, only with `SAL_REPORTS`): shoppers' reports in five queues (Frozen, Closed or
  moved, Disputed, Hours, Re-check); a row opens the case: its days, its reports by sender number, the file price and
  the shop's answer with its text (the operator only). **Read only**: `GET /v1/admin/reports…`; every decision stays
  `server reports` on the laptop (decision 73 (з)).
- **Demo data:** invented shops and price checks from `demo-data.json` → `shops`; actions change only the page and say
  "demo only".

**Setup (once, Alex):** on the server, `SAL_OPERATOR_EMAILS=<your Google address>` in the launchd job
`com.olikbobik.sal.serve` (see `server/README.md`). In Google Cloud, the "Solik Admin" client already lists
`https://recordsmen.github.io` and `http://localhost:8792` as authorized JavaScript origins; for the Sign in with Google
button on localhost Google also wants plain `http://localhost` in that list.

## Filters and definitions

- **Range:** today, 7 d, 30 d (both including today) or custom. Dates are the GA4 property's
  time zone; BigQuery uses UTC partition dates.
- **Platform:** GA4 `platform` = Android / iOS; crashes show one table per platform.
- **Test devices:** excluded from every analytics card unless *Include test devices (QA,
  emulators)* is on: rows with user property `qa=true` and rows whose `deviceModel` is an emulator
  or simulator (see `TEST_MODEL_RE` in `sources.js`). Crashlytics has no `qa`, so there the model
  rule applies to `device.model` alone.
- **Crash-free users** per version = 1 − (Crashlytics users with a fatal event ÷ GA4 active users
  on that `appVersion`). The Top line tile sums both platforms.
- **Store numbers:** not connected. App Store Connect Analytics needs a JWT from a `.p8` key and
  Play's Reporting API needs a service account; neither can sit in a public page.

## Add a metric

1. Make sure the app logs it (event + parameters). Register any parameter you want to group by as
   a GA4 custom dimension (step 5 above).
2. In `sources.js`, add a loader to `GA_SECTIONS`, e.g.

   ```js
   async recipeOpens(ctx) {
     return tally(await runReport(ctx, { dimensions: ["platform"], metrics: ["eventCount"], eventNames: ["recipe_open"] }));
   },
   ```

   `runReport` adds the date range, platform and test-device filters and fails with a readable
   message if a custom dimension isn't registered.
3. In `app.js` → `analyticsCards()`, add a card with its key.
4. Add the same key with fake numbers to both `android` and `ios` in `demo-data.json`, check it
   with the switch on, then publish.

## Publish

GitHub Pages on a private repo isn't free, so the page is published from the public repo
`Recordsmen/solik-admin` (Pages: branch `main`, root). It holds only the files of this folder.
The repo is created once, by hand:

```bash
gh repo create Recordsmen/solik-admin --public
```

After a change here is merged:

```bash
admin/publish.sh
```

The script copies this folder into a fresh clone of the Pages repo, commits as Recordsmen and
pushes. Pages updates in about a minute.
