# s3c design note: confirm it's you with LINE on the web (#3670)

Status: DRAFT, revision 5 (after four fresh security reviews). The founder approved revision 3 on 13 Nov 2026 (`3670 note approved`, recorded on the card). Revisions 4 and 5 fix the Medium that review round 3 left and what round 4 found in that fix. The page's own replace after a resolved `init` is new since the approval, so it needs a passing fresh review of its own. Docs only: no code, no LINE console change, no switch change, no env change.
Written 13 Nov 2026 against main `ed02b440d5` (production is on `f3dc3f7561`). Card #3670, slice s3c.
Every code claim cites `path:lines` at that commit. Every claim about LINE cites LINE's own pages (Sources).
What could not be checked is listed under UNVERIFIED, each with the check that settles it.

## TL;DR

- Recommended solution: Option A, as a parity slice. On the web, a member whose main login is LINE confirms with a fresh
  LIFF login (`liff.login()` out to LINE, back to the existing `/auth/line-callback`) through a dedicated proof LIFF app,
  and the app sends the LINE ID token to the existing `POST /auth/reauth/add-sign-in`. When adding a phone, step 1 runs
  before the SMS goes out, so the redirect never destroys a texted code. JavaScript only, no server change, no new server
  switch; the way stays inert until the proof LIFF id is set.
- Expected output: with a step-up switch on, a LINE-only member in Safari or Chrome adds a first phone without
  contacting support. Observable: `POST /auth/reauth/add-sign-in` answers 201 with a `reauth_proof`, then
  `POST /auth/firebase` links the number after one SMS. With both switches off nothing changes for anyone.
- Main tradeoff: once U6 shows that a normal sign-in never yields an ID token (or the fallback covers every site), A stops
  a copied or stolen GoGoCash session. It does not stop a person holding the member's unlocked phone or browser. LINE's own
  login page says auto login (the LINE app signed in on the phone) shows no login screen and takes precedence, SSO (a
  browser used for LINE before) needs one click, and only `prompt=login` forces a login screen even when SSO is available.
  `liff.login()` documents no such option, and the phone apps shipped in s3b most likely share the limit (LINE documents
  its automatic login as including the LINE SDK). So turning a switch on moves LINE-only members from manual support
  confirmation (slow, strong) to LINE confirmation (fast, passes with an unlocked device).
- Decision needed: none for D1 to D3: the founder approved A as a parity slice on revision 3 (B and C stay below). After
  the code lands, the LINE console steps, the browser checks and the Thai and Vietnamese review stay yours (Founder gates).

## Decision brief

- Problem/constraint: a LINE-only member on the web is sent to the support path today, because the LINE way runs only on
  the phone apps (`apps/app/src/auth/addSignInProof.ts:286-292`). The server half (slice 2b, #4594) already verifies a LINE
  ID token from the LIFF channel and needs no change. What is missing is a web client that survives the redirect to LINE
  and back, and that leaves no proof-capable token behind after a sign-in.
- Options (ranked):

| Option | Solution | Expected output | Time | Cost | Risk | Main tradeoff |
| --- | --- | --- | --- | --- | --- | --- |
| A (pick) | Dedicated proof LIFF app, LIFF redirect, existing server proof, confirm first for phone | LINE-only members confirm on the web | M, one web promote | none recurring; a second LIFF app and one public id | Low to medium | stops a copied session only; cannot require a login screen |
| B | Direct LINE Login (`prompt=login`, server nonce, PKCE), popup, new exchange route; the ID token never reaches the browser | also stops an unlocked browser, but not one that autofills the LINE password | L | new Login-channel secret, new route, maybe a callback URL | Medium to high | larger surface; does not raise the phone floor (s3b) |
| C | Do nothing on the web | LINE-only web members keep manual support confirmation, which stops both threats | none | support time per member | none new | the ticket stays open |

- Executive pick: A, as parity with what is already merged for the phones (s3b, #4742): a fresh main-login LINE sign-in
  counts as proof. It is not a defence against an unlocked device and the note says so (T2). If the unlocked device must
  be stopped for LINE-only members, A is the wrong build: B closes the browser case, the phone case (s3b) needs its own
  decision, and C stays until then.
- D1 what web LINE confirm must stop: a copied session (A, recommended) or also an unlocked browser (B). C keeps manual
  support confirmation, which stops both at the cost of support time. D2 order when adding a phone: confirm first
  (recommended) or on demand after the SMS (costs a second SMS). D3 scope of s3c-1: external browsers only; LINE's own
  browser after a device check (U3); no payout wallet (founder-locked code).
- Before building either, count how many LINE-only members add a phone on the external web, in LINE's browser and on the
  phones (U8). If the external web is a handful, C is the cheaper answer.
- Reversibility: A is one reverted web PR, or both step-up switches off (instant: the way is listed only while one is on),
  or the proof LIFF id unset (next web deploy). No data or schema change. B adds a route and a secret that need their own
  rollback.
- After approval (given on revision 3): build s3c-1 test-first (Test plan), Draft PR, fresh security review, web promote.
  Switches stay off until the founder gates pass.

## What exists today (main `ed02b440d5`)

Server (nothing to change for A):

- A LINE ID token proves step 1 at `POST /auth/reauth/add-sign-in` (`purpose`, `line_id_token`) and at
  `POST /auth/reauth/add-phone`, both rate limited (`max: 5` a minute, a higher per-client ceiling)
  (`apps/api/src/auth/auth.controller.ts:681-711`, `apps/api/src/auth/auth.controller.ts:635-663`,
  `apps/api/src/auth/dto/auth.dto.ts:536-544`).
- `proveWithLine` accepts a token when LINE's verify endpoint accepts it for an allowlisted channel, its `iat` is at most
  five minutes old and at most a minute ahead, it was minted after the last sign out everywhere, its `sub` is the
  account's main LINE id, and it is unused (burned under `line_id_token`)
  (`apps/api/src/auth/auth.service.ts:2703-2743`, `apps/api/src/auth/auth.service.ts:5480-5550`,
  `apps/api/src/auth/auth.service.ts:256`).
- Allowlisted channels: `LINE_CHANNEL_ID` (the LIFF channel the web signs in with) and `LINE_NATIVE_CHANNEL_ID`
  (`apps/api/src/auth/line-channel-allowlist.ts:9-18`). The API config holds no LINE Login channel secret
  (`apps/api/src/config/env.config.ts:90-93`).
- `line` is listed in `step_up_methods` only while a step-up switch is on and only for a member whose main login is LINE
  (`apps/api/src/auth/auth.service.ts:524-528`, `apps/api/src/auth/auth.service.ts:438-444`,
  `apps/api/src/auth/auth.service.ts:410-412`, `apps/api/src/auth/auth.service.ts:3556-3559`). A first phone needs the
  proof on the same switch condition, but only when the server sees no current phone, and a legacy `mobile` counts as a
  phone (`apps/api/src/auth/current-phone.ts:19-30`, `apps/api/src/auth/auth.service.ts:2368-2378`). So for a LINE-main
  member with no phone, "`line` is listed" means "a proof is required", and the client can confirm first with no new
  server field.
- Refusals the client must map: `PROOF_METHOD_NOT_AVAILABLE`, `FRESH_SIGN_IN_REQUIRED`, `SIGN_IN_MISMATCH` and
  `SUPPORT_REQUIRED` (`apps/api/src/auth/auth.service.ts:622-672`), a 502 when LINE's check is down and a 503 when no LINE
  channel is configured (`apps/api/src/auth/auth.service.ts:5480-5550`), and a 503 when the replay store is briefly down (#4803).

App:

- The LINE way is off outside the phone apps: `case "line"` is true only on Android and iOS with the native SDK, and its
  comment says the web "has no fresh LINE ID token yet" (`apps/app/src/auth/addSignInProof.ts:286-292`). A second filter
  drops an unsupported LINE from the list, which leaves a LINE-only member on the support path
  (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:275-278`).
- Native `confirmWithLine` gets the ID token in process, trades it at once, then logs the LINE session out
  (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:416-438`,
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:140-149`). The sheet's contract is
  `requestProof(request): Promise<string | null>` and "the proof is never kept in state"
  (`apps/app/src/auth/addSignInProof.ts:63-65`, `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:155-162`,
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:200-213`). The methods list comes from
  `GET /auth/social-links` and the proof goes to `/auth/reauth/add-sign-in`
  (`apps/app/src/auth/addSignInProof.ts:351-358`, `apps/app/src/auth/addSignInProof.ts:387-415`).
- The web's LINE client wraps LIFF v2 and reads only the access token and the profile; its `LiffSdk` type has no
  `getIDToken` (`apps/app/src/auth/lineLogin.ts:29-38`, `apps/app/src/auth/lineLogin.ts:660-675`). Both `requestLineLogin`
  and `resumeLineLogin` already take a LIFF id (`apps/app/src/auth/lineLogin.ts:540-545`,
  `apps/app/src/auth/lineLogin.ts:591`); the Mini App auto-login reads the same default id
  (`apps/app/src/auth/lineMiniApp.ts:134`).
- `requestLineLogin` redirects only when `liff.isLoggedIn()` is false, so a warm LIFF session is reused as it is
  (`apps/app/src/auth/lineLogin.ts:553-584`). The return trip, `resumeLineLogin`, spends a single-use snapshot of the
  return URL, then `liff.init()` redeems the code and may navigate again (U9), and it fails closed with no session
  (`apps/app/src/auth/lineLogin.ts:598-635`). LIFF keeps its own session in `localStorage` under `LIFF_STORE`, and
  `clearLineAuthState` (which calls `liff.logout()` and sweeps those keys) runs only at logout
  (`apps/app/src/auth/lineLogin.ts:396-483`, `apps/app/src/auth/session.ts:996-1004`).
- The LINE link (s3d-2, #4708) has the redirect-safe shape to copy: a non-secret owner scope in `sessionStorage` before
  leaving, step 1 run after the return, and "the proof never crosses the LINE redirect"
  (`apps/app/src/account/useSocialLinks.ts:277-340`,
  `apps/app/src/screens/CustomerLineAuthCallbackScreen.tsx:344-427`, `apps/app/src/auth/lineLogin.ts:56-62`).

## Why the web is different: the redirect, and a token left behind

Native resolves `signInWithLine()` in process. On the web the page unloads, and five things follow.

1. Memory is lost. After the SMS code the add-phone screen holds the Firebase confirmation and `idToken` in memory only
   (`apps/app/src/screens/CustomerProfilePhoneScreen.tsx:361-417`), by design: the number and credential never go "in a URL
   or persistent storage" (`apps/app/src/auth/profilePhoneAttempt.ts:11-14`). The SMS goes out first
   (`apps/app/src/screens/CustomerProfilePhoneScreen.tsx:181-195`) and step 1 runs after the code is entered, so a redirect
   there costs a second SMS.
2. Origin. Browser storage is per origin and LINE returns to the LIFF Endpoint origin
   (`apps/app/src/auth/canonicalWebOrigin.ts:6-12`, `apps/app/src/auth/canonicalWebOrigin.ts:83-90`,
   `apps/app/src/auth/lineLogin.ts:142-161`). The resolver rewrites every path for the staging alias, the legacy production
   host and Railway hosts (`apps/app/src/auth/canonicalWebOrigin.ts:126-130`), and only the auth paths for apex, www and
   beta (`apps/app/src/auth/canonicalWebOrigin.ts:110-120`). A member on such a host can come back to an origin that holds
   neither their session nor the pending marker.
3. Up to two loads on return, and the first may land on the Endpoint URL. LIFF's `init()` redeems the one-time code and
   may then navigate again (U9, `apps/app/src/auth/lineLogin.ts:598-635`). The handoff from an Endpoint landing copies only top-level
   parameters (`apps/app/src/auth/lineLogin.ts:294-323`), so `intent` can arrive only inside `liffRedirectUri` on that load
   (`apps/app/src/__tests__/line-login.test.ts:224-259`).
4. In-app browsers. In LINE's own browser the Mini App auto-login never redirects
   (`apps/app/src/auth/lineMiniApp.ts:106-118`), and the app already treats LINE's browser as restricted
   (`apps/app/src/account/socialLinkInAppBrowser.ts:47-56`).
5. A token left behind. See the next section.

## The ID token must not outlive the proof

A LIFF ID token exists only if the LIFF app has the `openid` scope (LIFF reference). If `openid` were switched on for the
existing sign-in LIFF app, every web LINE sign-in, link and Mini App launch would leave an ID token that the server accepts
as a proof for five minutes, readable by any script on the origin, and LIFF state is cleared only at logout
(`apps/app/src/auth/session.ts:996-1004`). A copied session plus that token would pass step 1. So:

- Do not add `openid` to the existing sign-in LIFF app. Add a dedicated proof LIFF app on the same channel (LINE allows up
  to 30 per channel) with `openid`, an Endpoint URL on the app origin, and its own id as a public config value. Sign-in,
  link and the Mini App stay on the old id. The claim that they then never get an ID token is U6, and it must be tested in
  the order that can fail: after a member has granted `openid` through the proof app.
- Fallback if the second app misbehaves: add `openid` to the existing app and clear LIFF state right after every
  `liff.init(` site: sign-in and link (`apps/app/src/auth/lineLogin.ts:553-584`, `apps/app/src/auth/lineLogin.ts:598-635`),
  the Mini App launch (`apps/app/src/auth/lineMiniApp.ts:157-160`) and the breakout helper inside LINE's browser
  (`apps/app/src/account/socialLinkInAppBrowser.ts:144-149`). A test greps the source for `liff.init(` so a new site fails
  until it is listed.
- Either way a test pins the invariant (Test plan 8): after a sign-in, a link and a proof, `liff.getIDToken()` is null and no
  `LIFF_STORE` value holds a token.

## Design (Option A)

### Flow: adding a phone, confirm first

```
Add phone opens (web)
  | GET /auth/social-links -> step_up_methods contains "line", and the account shows no phone
  | web LINE is supported here (support rule below)
  v
Sheet "Confirm it's you" -> member taps "Confirm with LINE"
  | 1. clearLineAuthState(): no old proof LIFF session (and no old marker) survives
  | 2. write the pending marker (sessionStorage): purpose, which add, owner scope, return path, start time, phase "started"
  |    (blocked storage: nothing starts)
  | 3. liff.init({ liffId: <proof LIFF id> }), then
  |    liff.login({ redirectUri: <LIFF origin>/auth/line-callback?intent=proof })        [page unloads]
  v
LINE: auto login, one SSO click, or a login screen. The code load can land on /auth/line-callback or on the Endpoint
URL, where intent=proof arrives only inside liffRedirectUri
  | 4. a load is a proof return only with a live marker AND intent=proof (top level, or inside a same-origin liffRedirectUri)
  | 5. code load (arrived with LIFF return parameters, read once into memory): set phase "redeeming", spend the return snapshot,
  |    then liff.init() redeems the code and may navigate away. Stop: no spend, no POST, even if init resolves first.
  |    init rejects: fail closed. init resolves: set the address bar to /auth/line-callback?intent=proof (history.replaceState),
  |    replace the location with /auth/line-callback?intent=proof on this origin, then stop. No timer clears anything
  | 6. final load (phase "redeeming", arrived without return parameters): init resolves with a session;
  |    only now spend the marker (read, then delete); same account scope; usable session
  | 7. liff.getIDToken()    (null: openid missing on the proof app, a dead end, the support path)
  | 8. POST /auth/reauth/add-sign-in { purpose, line_id_token } -> reauth_proof
  | 9. clearLineAuthState() whatever happened; hold the proof in memory; soft navigate to the return path
  | 10. "Start again" (a tap, after 15 seconds of waiting or a failure): clearLineAuthState(), soft navigate to the return path
  v
Add phone: number -> ONE SMS -> code -> POST /auth/firebase carries the held reauth_proof on the first attempt
```

### State: what crosses the redirect and what never does

| Item | Where | Crosses? | Rule |
| --- | --- | --- | --- |
| Pending marker: purpose, which add, owner scope, return path, start time, phase | `sessionStorage`, a new key beside `LINE_AUTH_RETURN_HREF_KEY` | yes | non-secret; written only by a tap; peeked on every proof return; phase goes `started` to `redeeming` on the code load; deleted on the final load that reads the token, on every failure and on "Start again", never cleared by a timer; ignored after 15 minutes so a slow LINE login (QR, 2FA) still works; also cleared at logout |
| Proof LIFF session (access and ID token) | LIFF's `localStorage` (`LIFF_STORE`) | yes, LIFF's own | exists only inside a proof; cleared at step 9, by the sweep below, and at logout |
| LINE ID token | memory of the return page | no | sent once, in the body; never logged, stored or put in a URL |
| `reauth_proof` | module memory (a held proof) | no, created after the redirect | bound to the purpose, the account and the add that started it; released only to that add; dropped 9.5 minutes after receipt |
| Number, SMS confirmation, Firebase `idToken` | module memory (`profilePhoneAttempt`) | never | unchanged |

### Fresh token rules

- The server decides freshness (`iat` within five minutes, `sub` equals the main LINE id, burned once). The client applies no
  age check: a skewed device clock (60 seconds slow, 4 minutes fast) would refuse tokens the server accepts, and the check
  saves nothing because every refusal comes before the burn.
- There is no warm session to reuse: a proof always starts from a cleared proof LIFF session. A `FRESH_SIGN_IN_REQUIRED`
  answer ends the attempt with "try again", started by the member's next tap, never by an automatic second redirect.
  `resumeLineLogin` never starts a login, so there is no loop. `SIGN_IN_MISMATCH` (LINE answered for another LINE account)
  clears LIFF state so the next try starts clean.
- The held proof is timed from receipt on the monotonic clock and on the device date, and is dropped when either passes its
  limit: a sleeping phone can stop the monotonic clock, and a changed device date must not keep a proof alive. The marker
  crosses page loads, so it carries a start time on the device date; that only decides whether to say "start again",
  because the server judges the token.

### Where step 1 runs

Confirm first where the member would lose something they cannot cheaply retype. Confirm on demand where the action is one tap.

| Purpose | Surface | s3c-1 |
| --- | --- | --- |
| `phone_add` | Add phone | confirm first (entry gate). Never offered on demand after the SMS |
| `social_link`, `line_link`, `telegram_link`, `minipay_link` | Profile link taps | on demand through the shared sheet; after the return, the next tap of that same add takes the held proof |
| `email_password_link`, `email_change` | forms with typed input and codes | not offered by web LINE in s3c-1; they keep their other ways or the support path. Input would be lost, and "`line` is listed" cannot tell whether the add route needs a proof, because `PHONE_ADD_STEP_UP_ENABLED` covers a first phone while `ADD_SIGN_IN_STEP_UP_ENABLED` covers every add route (`knowledge/delivery/kill-switches.md:29-30`) |
| `payout_wallet` | withdraw | out of scope: its app code sits under the founder-locked `withdraw` path |

Entry gate rules for `phone_add`:

- It runs when `line` is listed and the account shows no phone. A legacy `mobile` the server can normalise counts as a phone
  and takes the change-phone path (`apps/api/src/auth/current-phone.ts:19-30`). The app reads phones more loosely than the
  server, so the server has the last word: an `ADD_PHONE_PROOF_REQUIRED` answer returns the member to the entry gate
  whatever the app thought.
- Send code stays disabled until a proof is held, and the SMS goes out only in the first 3 minutes after the proof arrives.
  The proof is dropped at 9.5 minutes, so delivery, entry and the add keep at least 6 minutes. Otherwise the page asks to
  confirm again first.
- If the add fails after the proof was spent (the number claim can fail after the spend and answer 500,
  `apps/api/src/auth/auth.service.ts:2377-2398`), or the proof expired, the member goes back to the entry gate, never to the
  support path. A failure before the spend (a 409, a network error) leaves the proof held and allows a retry within its life.
- If the gate's `GET /auth/social-links` call fails, the page behaves as today. A LINE-only member then reaches the SMS and
  the `ADD_PHONE_PROOF_REQUIRED` answer returns them to the gate, which retries the call: one wasted SMS in a rare failure.

### Return handling: `intent=proof` on `/auth/line-callback`

Every failure below clears the marker and the proof LIFF session, shows a message in the app and never sends the member to login.

- A callback is a proof return only with a live marker AND `intent=proof`, at the top level or inside a same-origin
  `liffRedirectUri` for `/auth/line-callback`. `liffClientId` cannot tell the two LIFF apps apart, because it is the channel
  id (`apps/app/src/__tests__/line-login.test.ts:119-127`, `docs/line-login-channel.md:18-19`). A marker alone, or
  `intent=proof` alone, does nothing, and a sign-in or link callback never enters the proof branch, so an abandoned marker
  cannot capture a later sign-in.
- `intent=proof` with no live marker sweeps LIFF state and stops, without calling `liff.init()`, so a trip that died
  between init and step 9 leaves no token behind.
- The marker carries a phase, and each load is classified once, from the URL it arrived with, held in memory: the route reads
  whether that URL carried LIFF return parameters when its module is evaluated (what `captureLineAuthReturnHref` returns,
  `apps/app/src/auth/lineLogin.ts:262-283`, called at `apps/app/app/auth/line-callback.tsx:6`) and passes that one fact down.
  It is never read back from storage and never recomputed, so a leftover snapshot, Expo Router cleaning the address bar or an
  effect that runs twice cannot change it, and the flow runs once per document. A code load arrived with the parameters
  (`hasLineAuthReturnParams`, `apps/app/src/auth/lineLogin.ts:245-260`, over the keys at `apps/app/src/auth/lineLogin.ts:65-72`).
  It sets `redeeming` and spends the return snapshot before it calls `liff.init()` with the proof id, then stops: `init()`
  redeems the code and may then navigate away, so anything after it may never run (`apps/app/src/auth/lineLogin.ts:598-635`),
  and the existing test models that as a rejection, which hides an `init` that resolves first
  (`apps/app/src/__tests__/line-login.test.ts:487-498`). Only a final load spends the marker and posts: phase `redeeming` and
  arrived without return parameters. A reload of the code load, or a second code load after the back button, is never final.
  A load with a live marker and `intent=proof` in phase `started` and no return parameters is neither: it fails closed with the sweep.
- No timer clears the marker or LIFF state: a slow link only makes the member wait. `init()` rejecting fails closed at once.
  `init()` resolving on a code load means the redeem is done but no spend is allowed here, so the page first sets the address
  bar to `/auth/line-callback?intent=proof` with `history.replaceState`, then replaces the location with
  `/auth/line-callback?intent=proof` on its own origin and stops; the final load spends. The bar comes first because LIFF's
  Android step (U9) reads the referrer: a referrer that still holds `liffClientId` can make the final load's `init()` wait
  behind a LINE alert that never settles. A page still waiting after 15 seconds offers "Start again", a tap that clears
  everything and goes back to the marker's return path. The marker also expires after 15 minutes.
- No session, or an account scope that differs from the marker's: session-expired words. No server call.
- `getIDToken()` is null (`openid` missing on the proof app): the way cannot confirm. A LINE-only member lands on the support
  path, as native does (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:416-438`).
- `liff.init()` keeps `withLoginOnExternalBrowser` off, as today (`apps/app/src/auth/lineLogin.ts:553-584`), so LIFF never
  logs in on its own and skips our callback handoff. The return path is sanitized with `sanitizeCallbackPath` when written
  and again when used (`apps/app/src/auth/lineLogin.ts:142-161`).
- Single flight: the marker is deleted on the final load that reads the token, before the exchange. A reload or a second tab
  then finds nothing, calls nothing and fails closed. A tab that LIFF's Android alert opens with `window.open` copies
  `sessionStorage`, marker included, so a copy can post once more; the server's burn answers that with `FRESH_SIGN_IN_REQUIRED`.
- After success, navigate with a soft `replace`. The hard document load used after a sign-in would drop the held proof.
- Support rule for the sheet: web LINE is offered only when the proof LIFF id is configured, the browser is not a restricted
  in-app browser, and the page origin is the origin LINE returns to. On an alias host the way is hidden. LINE's own browser
  gets "open GoGoCash in Safari or Chrome" with the existing breakout helper
  (`apps/app/src/account/socialLinkInAppBrowser.ts:119-132`) until s3c-2.

## Security analysis

| Threat | Control | Pinned by |
| --- | --- | --- |
| T1 Copied GoGoCash session used from another device | the server needs a LINE ID token for the account's main LINE id, minted in the last five minutes, used once (`apps/api/src/auth/auth.service.ts:2703-2743`) | existing `apps/api/src/auth/line-reauth-proof.spec.ts` |
| T2 Someone holding the unlocked phone or browser | the expected case, not an edge: it passes under A. LINE shows no screen for auto login ("auto login will take precedence"), needs one click for SSO, and `liff.login()` documents no way to force a screen. Probably the same as s3b (LINE's automatic login includes the LINE SDK). B closes the browser case only (not an autofilled password); the phone case needs its own decision | accepted risk, stated in the PR; U1 measures what LIFF does |
| T3 Forged or injected callback (login CSRF) | needs `intent=proof` and a marker set by a tap in this tab; whatever LIFF redeems, a token for another LINE account fails the server's `sub` match, so the worst case is a refused attempt | render test: a callback with no marker calls nothing |
| T4 Replay of a token or proof | server burn; proof is single use, member bound and purpose bound; the client keeps neither beyond memory | existing server specs; new test: a second load calls nothing |
| T5 Open redirect through the return path | `sanitizeCallbackPath` at write and at use | unit test with hostile paths |
| T6 Return to the wrong origin | the way is hidden unless the page origin is the return origin | unit test: an alias host hides the way |
| T7 Stale or foreign LIFF session supplies a token | proof LIFF session cleared before login; `SIGN_IN_MISMATCH` clears | render test |
| T8 Tokens left at rest in `localStorage` | `clearLineAuthState()` at step 9 whatever happened, on every failure, on "Start again", at logout, and by the sweep on a marker-less proof load | render test: no `LIFF_STORE` value after a proof, success, failure or a trip that died |
| T9 Double submit or two tabs | marker deleted before the exchange; single flight | render test |
| T10 Redirect loop | no automatic second redirect to LINE; `resumeLineLogin` never logs in; the page's one own replace targets a URL with no return parameters, and a final load never replaces | render test: one `liff.login` at most and one replace at most |
| T11 Account switch mid trip | owner scope checked on return and again when the held proof is taken | render test |
| T12 Console misconfigured (`openid` missing) | a null ID token means the way is unavailable, never a silent success | render test |
| T13 Secrets in logs, URLs, analytics | none of token, proof, code or number is written anywhere | grep test on the new module |
| T14 A proof-capable token left behind by a sign-in | dedicated proof LIFF app, so a sign-in has no ID token to leave (to be shown by U6); the fallback clears at every `liff.init(` site | tests: after a sign-in, a link and a proof, `liff.getIDToken()` is null and no `LIFF_STORE` value holds a token |
| T15 A held proof spent by another add of the same purpose | bound to the add that started it (which add), released only to it, dropped at 9.5 minutes, cleared on leaving the flow, sign out and account change | unit test: a proof for Facebook is not given to the next Google tap |
| T16 Device clock skew or sleep | no client age check; the held proof is dropped when the monotonic clock or the device date passes its limit; the server's clock decides | tests with a skewed and a frozen clock |

## What changes where

- App, JavaScript only. It reaches the web with the next promote; the phones receive the same JavaScript with their next OTA,
  but no new behaviour runs there. Files: `apps/app/src/auth/lineLogin.ts` (`getIDToken` in the `LiffSdk` type, proof start and
  return helpers, the new marker key added to `clearLineAuthState`), two new small modules beside it (the marker and the held
  proof; the start and return flow), the callback route `apps/app/app/auth/line-callback.tsx` (it picks a new proof page,
  `apps/app/src/screens/CustomerLineProofCallbackScreen.tsx`, by intent, so the sign-in and link screen stays as it is),
  `apps/app/src/auth/addSignInProof.ts` (the web support rule), `apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts` and
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx` (web `signInWithLine` starts the redirect; `requestProof`
  takes a held proof first), `apps/app/src/screens/CustomerProfilePhoneScreen.tsx` (entry gate, held proof on the first
  attempt) and the message files, starting with `apps/app/src/messages/mobile-overlay.en.json` (the `th` and `vi` files too).
- Words: reuse the shipped "Confirm with LINE" button. New lines (English draft; Thai and Vietnamese need native review, and
  member-facing wording is the founder's call): "Opening LINE", "This confirmation expired. Start again.", "Confirmed with
  LINE. Add your number now.", "Open GoGoCash in Safari or Chrome to confirm with LINE." The return page reuses shipped lines
  only (the sheet's title and per-add words, its expired, unavailable, mismatch and support answers, "Start again", "Back to profile").
- Config: one public value, the proof LIFF id, on the web service per environment. Not a secret; no server env var, no new switch.
- Server: nothing for A. LINE console: a second LIFF app on the existing channel with `openid`; the existing sign-in LIFF app is untouched.
- Founder-locked paths: none touched. `payout_wallet` is excluded because its code is locked.

## Test plan (RED first)

Existing homes: `apps/app/src/__tests__/line-login.test.ts`, `apps/app/src/__tests__/customer-line-auth-callback.render.test.tsx`,
`apps/app/src/__tests__/line-link-step-up.render.test.tsx`, `apps/app/src/__tests__/add-sign-in-step-up-line.render.test.tsx`,
`apps/app/src/__tests__/add-sign-in-step-up-flow.test.ts`, `apps/app/src/__tests__/customer-profile-phone.render.test.tsx`.

1. Marker: peeked on every proof return; phase goes `started` to `redeeming` on the code load; deleted on the final load that reads the token, on every failure and on Start again; expires at 15 minutes; malformed refused; purpose allowlist; hostile return path sanitized; cleared at logout.
2. Both signals: `intent=proof` with no marker sweeps LIFF state and calls no `liff.init` and no POST; a stale marker with a sign-in or link callback leaves those flows unchanged (regression pin).
3. Two loads: the Endpoint-landing fixture (`intent=proof` only inside `liffRedirectUri`) is a proof return; a render test whose mocked `init` navigates on the code load, one whose mocked `init` never settles (a navigation in flight) with the clock moved past 5 seconds and past 14 minutes, one whose `init` rejects and one whose `init` resolves on the code load never spend the marker and never post, and none of them clears the marker or LIFF state on a timer; a resolved `init` replaces the location once with `/auth/line-callback?intent=proof`; the final load posts once; a reload of the code load and a second code load after the phase flip are not final; a final load with no session fails closed; the arrival fact is read once and never from storage: a final load with a leftover snapshot stays final and does not replace, and a code load whose effect runs again after the address bar was cleaned does not spend; phase `started` with no return parameters fails closed with the sweep; a resolved `init` sets the address bar before it replaces the location; the flow runs once per document; "Start again" appears at 15 seconds and clears nothing until it is tapped, then clears and goes back to the marker's return path.
4. Held proof: bound to purpose, account and add; released only to that add; kept through a 409 or a network failure; gone once the server refuses it; dropped at 9.5 minutes on whichever of the monotonic clock or the device date passes first (a test freezes the monotonic clock); cleared on sign out, account change and leaving the flow.
5. Entry gate: shown only when `line` is listed and the account shows no phone; Send code disabled until a proof is held and allowed only in the first 3 minutes; an `ADD_PHONE_PROOF_REQUIRED` answer returns to the gate whatever the app read as the phone; a failure after the spend returns to the gate; a failing `GET /auth/social-links` falls back to today's behaviour; one SMS in total on the happy path.
6. Return: exactly one `POST /auth/reauth/add-sign-in` with `purpose` and `line_id_token` and no LINE access token anywhere; no marker, wrong account, expired marker or null token means no POST and everything cleared; `FRESH_SIGN_IN_REQUIRED` ends in "try again" with no second `liff.login`; `SIGN_IN_MISMATCH` clears LIFF state.
7. Clock: a skewed device clock (60 seconds slow, 4 minutes fast) does not change what happens to a fresh token.
8. Invariant: after a sign-in, a link, a Mini App launch and a proof, `liff.getIDToken()` is null and no `LIFF_STORE` value holds a token; the grep for `liff.init(` sites matches the fallback list.
9. Support rule: an alias host, a restricted browser or a missing proof LIFF id hides the way; the phones are unchanged.
10. Grep test: the new module never logs a token, proof, code or number.

Mutants: break each guard in turn (marker phase, both-signals rule, owner scope, the origin rule, clear after proof, the clock rule, soft versus hard navigation, the final-load rule, the replace after a resolved init, a clear on a timer) and see a test go red; compare test counts with a clean run. Run under `TZ=UTC`, `TZ=Asia/Bangkok` and `TZ=America/Los_Angeles`. A real LINE round trip, the token's `amr` and iOS Safari storage across the LINE hop cannot be proven in vitest: they are U1, U5 and U9.

## Slices

- s3c-1 (M, JavaScript only): everything above. If it passes about 400 counted lines, split into (a) helpers, marker, held proof and the callback branch with tests, then (b) the sheet, `requestProof` and add-phone wiring with tests.
- s3c-2 (S, only after U3): LINE's own browser and Mini App. No redirect in the LIFF browser, but token age at launch is unknown.
- s3c-3 (S, optional, a public API change so the founder's call): a `step_up_required` field on `GET /auth/social-links`, so the email and password link and the email change can confirm first too.
- s3c-H (L, only if B is chosen): direct LINE Login with `prompt=login`, a server nonce bound to member and purpose, PKCE and a new exchange route holding a Login-channel secret (LINE's token endpoint requires client authentication, in a Basic header or the body, and states no PKCE-only exception). It can run in a popup, which removes the redirect problem, but LINE's page in a popup is untested here.

## Founder gates (before any switch goes on)

1. LINE console, staging first, then production: add the proof LIFF app on the existing channel with `openid` and an Endpoint URL on the app origin, and set its id as the public config value on the web service. Do not add `openid` to the existing sign-in LIFF app.
2. Browser checks on Safari (iPhone), Chrome (Android) and desktop Chrome: the flow completes in under a minute; record `amr` (U1); run a proof first, then a normal LINE sign-in and a Mini App launch inside LINE with the same account, and confirm `liff.getIDToken()` is null (U6); the two URLs of a proof return match the design (U9); an alias host hides the way. Back button and reload, case by case: a reload of the code load replaces once and completes; a reload of the final load before the spend completes; a load after the spend or after a failure fails closed with no POST. On Chrome Android run the proof once through SSO or a typed password (LINE app not signed in) and once through the LINE app, and record whether LINE's alert appears and whether `lineAppVersion` is in the return URL (U9).
3. Thai and Vietnamese review of the new lines.
4. The gates already on the card stay: the Android and iOS device checks, `LINE_NATIVE_CHANNEL_ID` on staging and production, the LINE console provider check for channel 2009098578, and the support runbook reading ready (`docs/runbooks/support-required-confirm-member.md:21` says why the step-up exists: to stop someone who holds the member's unlocked app, which is also the limit of A).

## UNVERIFIED

- U1. Whether LIFF's `liff.login()` follows LINE's documented login order (auto login, then SSO, then a screen). LINE documents that order for LINE Login's authorization URL; the LIFF reference says only "performs the login process". Check: on staging, with the LINE app signed in on a phone and with a desktop browser that used LINE before, run the proof and decode only `amr` and `iat` of the token locally (never paste a token anywhere). Read `lineautologin` and `linesso` as no password typed, and a missing `amr` (LINE omits it "under certain conditions") as unknown.
- U2. Whether adding the proof LIFF app changes what existing members see. Check: read each LIFF app's scopes in the console first (staging's is documented as `profile`, `openid`, `docs/line-login-channel.md:86-91`), sign in with LINE on the existing app before and after, and open the proof app in a fresh browser profile to see its consent screen.
- U3. In LINE's own browser, whether the ID token is re-issued at every `liff.init()` and how old it is after the app has been open for six minutes. The LIFF reference says the SDK gets an ID token when `liff.init()` runs and is silent on refresh. Check: on a phone inside LINE, open GoGoCash, wait six minutes, decode `iat` of `liff.getIDToken()` on the proof app and compare it with the open time.
- U4. What `liff.logout()` clears beyond LIFF's own storage. The reference says only "Logs out". The design does not depend on it, because `clearLineAuthState` sweeps `LIFF_STORE` itself. Check: after a proof, list `localStorage` keys starting with `LIFF_STORE` in the browser console; expect none.
- U5. Hosting and storage. Whether `sessionStorage` survives the LINE hop on iOS Safari when LINE returns through another browser context, and which hosts LINE-only members use. LIFF requires the return URL to begin with the Endpoint URL, and the resolver leaves non-auth paths on apex, www and beta where they are. Check: iPhone Safari and LINE's browser, start from each, confirm the marker is present on return (absent must fail closed); compare the Endpoint URL in the LINE console with the app host members use.
- U6. Two LIFF apps on one channel. LINE states the 30-app cap. It does not state whether scopes and stored tokens are separate per app, whether two apps can share one Endpoint URL, or what a page does that initializes a second app after the first. Check: on staging, create the proof app and run a proof first (this grants `openid` on the channel to that LINE account), then sign in on the web with the existing app and launch GoGoCash inside LINE with the same account, and confirm `liff.getIDToken()` is null and no `LIFF_STORE` value holds a token; then initialize both ids in one page load and note what `init` does. If any of it fails, use the fallback in "The ID token must not outlive the proof".
- U7. That the production LIFF channel id equals the production `LINE_CHANNEL_ID`. The value was not read. Web LINE sign-in working in production implies it. Check: compare the two ids in the console and in Railway (ids only, no secrets).
- U8. The audience: how many LINE-only members add a phone on the external web, in LINE's browser and on the phones. Check: the member sign-in log is written only while `MEMBER_SIGN_IN_LOG_ENABLED=1`, default off (`knowledge/delivery/kill-switches.md:31`), and it logs sign-ins, not phone adds, so first confirm it has rows. If it has none, count LINE-only members from the member records and ask support how many add-phone requests they handle. Either needs the founder's go.
- U9. Where LINE lands after a proof login, and the exact URLs of both loads. LIFF documents only "performs the login process"; the repo's fixtures show a landing on the Endpoint URL with the target inside `liffRedirectUri`. LINE's own SDK (version string 2.32.0, read in its minified source on 13 Nov 2026) redeems the code in `init()` and calls `location.replace` only when the URL carries `liff.state`, after which `init()` never settles; without it `init()` usually resolves on the same load and leaves `code`, `liffClientId` and `liffRedirectUri` in the address bar. On Android outside LINE `init()` also runs one more step after the exchange (`autoLoginWorkaround` in its strings): unless `lineAppVersion` 13.10.0 or later is in the URL or the referrer, or the URL has `liffIsEscapedFromApp`, it either navigates to the same URL with `liffIsEscapedFromApp=true` added (the URL has `liffClientId` and the referrer contains `access.line.me`) or shows LINE's alert and never settles (the referrer holds `liffClientId`, or the URL has `liffClientId` and the referrer is an `android-app://` URL or empty with one history entry); the alert's button opens the same URL with `liffIsEscapedFromApp=true` in a new tab and closes the page. Step 5 handles both shapes and keeps the final load's referrer free of `liffClientId`. Check: on staging with the network panel open, run a proof and record the first URL after LINE and the next one (path and parameter names only, no values); confirm `intent=proof` is where the design expects it, whether `liff.state` and `lineAppVersion` are present, which parameters remain on the final load, and, on Chrome Android, whether the alert appears.

## Out of scope

Telegram's Mini App step (s3e), a MiniPay Profile link client, turning any switch on, and the withdraw wallet proof. The LINE console and web service config changes are founder steps, listed in Founder gates.

## Sources

Checked 13 Nov 2026.

- LIFF reference, https://developers.line.biz/en/reference/liff/ : `liff.login()` documents only `redirectUri`, which must begin with the Endpoint URL, and no `prompt`, `max_age` or `nonce`; `liff.logout()` is documented as "Logs out"; `getIDToken()` needs `openid` in the LIFF app's scope and is valid one hour; in an external browser the token arrives after `liff.login()`, the user's login and `liff.init()`.
- LIFF registration, https://developers.line.biz/en/docs/liff/registering-liff-apps/ : "You can add up to 30 LIFF apps to each channel"; scopes are set when a LIFF app is added; the page does not say whether two apps can share an Endpoint URL.
- ID token, https://developers.line.biz/en/docs/line-login/verify-id-token/ : claims `iss`, `sub`, `aud`, `exp`, `iat`; `auth_time` only when `max_age` was sent; `nonce` only when sent; `amr` values `pwd`, `lineautologin`, `lineqr`, `linesso`, `mfa`, and "Not included in the payload under certain conditions".
- LINE Login, https://developers.line.biz/en/docs/line-login/integrate-line-login/ : auto login ("The LINE Login screen or the confirmation screen isn't displayed", while logged in to LINE's smartphone app; "auto login will take precedence"); SSO in a browser used for LINE before ("The user can log in only by clicking the login button"); `prompt=login` ("auto login is disabled", the screen shows even with an SSO session); `max_age`, `nonce`, `state` and PKCE `S256` on the direct authorize endpoint.
- Token endpoint, https://developers.line.biz/en/reference/line-login/ : "you must authenticate the client" with `client_id` and `client_secret` (Basic header or body); no PKCE-only exception is stated.
- LIFF SDK, https://static.line-scdn.net/liff/edge/2/sdk.js : read in its minified form on 13 Nov 2026 (version string 2.32.0). `init()` exchanges the `code` only when the URL has one, no session exists and a stored PKCE verifier exists, taking `redirect_uri` from the `liffRedirectUri` parameter; its `location.replace` during `init()` happens only when the URL carries `liff.state`, after which `init()` never settles; its address-bar cleaner removes hash tokens and `liff.utm_` parameters only. On Android outside LINE it also runs a step that reads `lineAppVersion`, the referrer and `liffIsEscapedFromApp` and either navigates to the same URL with `liffIsEscapedFromApp=true` or shows an alert through a promise that never settles (U9). LINE serves the floating `edge/2` version, so this can change without notice here.
- In the repo: `docs/line-login-channel.md:86-91` (callback URL and the LIFF scope `profile`, `openid` already documented for staging).
