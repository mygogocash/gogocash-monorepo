# s3c design note: confirm it's you with LINE on the web (#3670)

Status: DRAFT for the founder's approval. Docs only: no code, no LINE console change, no switch change, no env change.
Written 13 Nov 2026 against main `ed02b440d5` (production is on `f3dc3f7561`). Card #3670, slice s3c.
Every code claim below cites `path:lines` at that commit. Every claim about LINE cites LINE's own pages (Sources).
What could not be checked is listed under UNVERIFIED, each with the check that settles it.

## TL;DR

- Recommended solution: Option A. On the web, a member whose main login is LINE confirms with a fresh LIFF login
  (`liff.login()` out to LINE, back to the existing `/auth/line-callback` route) and the app sends the LINE ID token
  to the existing `POST /auth/reauth/add-sign-in`. For adding a phone, "confirm first": step 1 runs before the SMS
  goes out, so the redirect never destroys a texted code. JavaScript only, no server change, no new switch.
- Expected output: with a step-up switch on, a LINE-only member in Safari or Chrome adds a first phone without
  contacting support. Observable: `POST /auth/reauth/add-sign-in` answers 201 with a `reauth_proof`, then
  `POST /auth/firebase` links the number after exactly one SMS. With both switches off nothing changes for anyone.
- Main tradeoff: A gives the same server check as the phone apps already shipped (s3b, #4742): a LINE ID token minted
  in the last five minutes for the account's own LINE id. That stops a copied GoGoCash session used from another
  device. A cannot require a login screen, because `liff.login()` has no such option, so a person at a browser that
  is also signed in to LINE may get through, depending on what LINE does (U1). Forcing a screen is Option B (direct
  LINE Login with `prompt=login`): size L, a new server route and a new secret.
- Decision needed: approve A with "confirm first" (D1 to D3 below), or ask for B. After the code lands, the LINE
  console scope, the browser checks and the Thai and Vietnamese review stay yours (Founder gates).

## Decision brief

- Problem/constraint: a LINE-only member on the web is sent to the support path today, because the LINE way is
  supported only on the phone apps (`apps/app/src/auth/addSignInProof.ts:286-292`). The server half (slice 2b, #4594)
  already verifies a LINE ID token from the LIFF channel and needs no change. What is missing is a web client that
  survives the redirect to LINE and back.
- Options (ranked):

| Option | Solution | Expected output | Time | Cost | Risk | Main tradeoff |
| --- | --- | --- | --- | --- | --- | --- |
| A (pick) | LIFF redirect, existing server proof, confirm first for phone | LINE-only members confirm on the web | M, one web promote | none recurring; console scope `openid` | Low to medium | same server check as the phones; cannot require a login screen |
| B | Direct LINE Login (`prompt=login`, `max_age`, server nonce), popup or redirect, new exchange route | also stops the unlocked browser | L | new Login-channel secret, new route, new console callback URL | Medium to high | larger surface; new secret to guard |
| C | Do nothing on the web | LINE-only web members keep the support path | none | support time per member | none new | the ticket stays open |

- Executive pick: A. It matches the server check already accepted on the phones, ships with the next web promote,
  adds no route or secret, and removes the support detour. B is a hardening slice to choose only if the unlocked
  browser is judged to need it; U1 measures how much B would add before anyone pays for it.
- D1 approach: A (recommended) or B. D2 ordering: confirm first for adding a phone (recommended) or on demand
  after the SMS (costs a second SMS). D3 scope of s3c-1: external browsers only, LINE's own browser after a device
  check (U3), and no payout wallet (its code is founder-locked).
- Reversibility: A is one reverted web PR, or both step-up switches off (the way is listed only while one is on).
  No data or schema change. B would add a route and a secret that need their own rollback.
- After approval: build s3c-1 test-first (Test plan), Draft PR, fresh security review, then the web promote.
  Switches stay off until the founder gates pass.

## What exists today (main `ed02b440d5`)

Server (nothing to change for A):

- A LINE ID token proves step 1 at `POST /auth/reauth/add-sign-in` (`purpose`, `line_id_token`) and at
  `POST /auth/reauth/add-phone`, both rate limited (`max: 5` a minute, with a higher per-client ceiling)
  (`apps/api/src/auth/auth.controller.ts:681-711`, `apps/api/src/auth/auth.controller.ts:635-663`,
  `apps/api/src/auth/dto/auth.dto.ts:536-544`).
- `proveWithLine` accepts a token when LINE's verify endpoint accepts it for an allowlisted channel, its `iat` is at
  most five minutes old and at most a minute ahead, it was minted after the last sign out everywhere, its `sub` is
  the account's main LINE id, and it has not been used (burned under `line_id_token`)
  (`apps/api/src/auth/auth.service.ts:2703-2743`, `apps/api/src/auth/auth.service.ts:5480-5550`,
  `apps/api/src/auth/auth.service.ts:256`).
- Allowlisted channels: `LINE_CHANNEL_ID` (the LIFF channel the web signs in with) and `LINE_NATIVE_CHANNEL_ID`
  (`apps/api/src/auth/line-channel-allowlist.ts:9-18`). The API config holds no LINE Login channel secret
  (`apps/api/src/config/env.config.ts:90-93`).
- `line` is listed in `step_up_methods` only while a step-up switch is on and only when LINE is the account's main
  login (`apps/api/src/auth/auth.service.ts:524-528`, `apps/api/src/auth/auth.service.ts:438-444`,
  `apps/api/src/auth/auth.service.ts:410-412`, `apps/api/src/auth/auth.service.ts:3556-3559`). A first phone needs
  the proof on exactly the same condition (`apps/api/src/auth/auth.service.ts:2368-2378`). So for a LINE-main member
  with no phone, "`line` is listed" means "a proof is required". That is what lets the client confirm first with no
  new server field.
- Refusals the client must map: `PROOF_METHOD_NOT_AVAILABLE`, `FRESH_SIGN_IN_REQUIRED`, `SIGN_IN_MISMATCH`
  (`apps/api/src/auth/auth.service.ts:622-652`).

App:

- The LINE way is off outside the phone apps: `case "line"` is true only on Android and iOS with the native SDK, and
  its comment says the web "has no fresh LINE ID token yet" (`apps/app/src/auth/addSignInProof.ts:286-292`). A second
  filter drops an unsupported LINE from the list, which leaves a LINE-only member on the support path
  (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:275-278`).
- Native `confirmWithLine` gets the ID token in process, trades it at once, then logs the LINE session out
  (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:416-438`,
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:140-149`).
- The sheet's contract is `requestProof(request): Promise<string | null>`, and "the proof is never kept in state"
  (`apps/app/src/auth/addSignInProof.ts:63-65`, `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:155-162`,
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx:200-213`). The methods list comes from
  `GET /auth/social-links` and the proof goes to `/auth/reauth/add-sign-in`
  (`apps/app/src/auth/addSignInProof.ts:351-358`, `apps/app/src/auth/addSignInProof.ts:387-415`).
- The web's LINE client wraps LIFF v2 and reads only the access token and the profile. Its `LiffSdk` type has no
  `getIDToken` (`apps/app/src/auth/lineLogin.ts:29-38`, `apps/app/src/auth/lineLogin.ts:660-675`).
- `requestLineLogin` redirects only when `liff.isLoggedIn()` is false, so a warm LIFF session is reused as it is
  (`apps/app/src/auth/lineLogin.ts:553-584`). The return trip, `resumeLineLogin`, spends a single-use snapshot of the
  return URL, then `liff.init()` redeems the code and navigates again, and it fails closed when there is no session
  (`apps/app/src/auth/lineLogin.ts:598-635`).
- LIFF keeps its own session in `localStorage` under `LIFF_STORE`; `clearLineAuthState` calls `liff.logout()` and
  sweeps those keys (`apps/app/src/auth/lineLogin.ts:396-483`).
- The LINE link (s3d-2, #4708) already has the redirect-safe shape to copy: a non-secret owner scope in
  `sessionStorage` before leaving, step 1 run after the return, and "the proof never crosses the LINE redirect"
  (`apps/app/src/account/useSocialLinks.ts:277-340`,
  `apps/app/src/screens/CustomerLineAuthCallbackScreen.tsx:344-427`, `apps/app/src/auth/lineLogin.ts:56-62`).

## Why the web is different: the redirect

Native resolves `signInWithLine()` in process. On the web the page unloads, and five things follow.

1. Memory is lost. After the SMS code, the add-phone screen holds the Firebase confirmation and `idToken` in memory
   only (`apps/app/src/screens/CustomerProfilePhoneScreen.tsx:361-417`), by design: the number and credential never
   go "in a URL or persistent storage" (`apps/app/src/auth/profilePhoneAttempt.ts:11-14`). Step 1 runs after the SMS
   goes out (`apps/app/src/screens/CustomerProfilePhoneScreen.tsx:181-195`), so a redirect there costs a second SMS.
2. Origin. Browser storage is per origin, and LINE returns to the LIFF Endpoint origin
   (`apps/app/src/auth/canonicalWebOrigin.ts:6-12`, `apps/app/src/auth/canonicalWebOrigin.ts:83-90`,
   `apps/app/src/auth/lineLogin.ts:142-161`). A member on an alias host comes back to an origin that holds neither
   their session nor the pending marker.
3. A warm LIFF session. LIFF keeps tokens in `localStorage`, an ID token lives one hour (LIFF reference) and the
   server wants five minutes. Reusing a warm session would hand the server an old token.
4. Two loads on return. LIFF's `init()` redeems the one-time code, then navigates again
   (`apps/app/src/auth/lineLogin.ts:598-635`). A marker must survive both, and a reload must not replay anything.
5. In-app browsers. In LINE's own browser the Mini App auto-login never redirects
   (`apps/app/src/auth/lineMiniApp.ts:106-118`), and the app already treats LINE's browser as restricted
   (`apps/app/src/account/socialLinkInAppBrowser.ts:47-56`).

## Design (Option A)

### Flow: adding a phone, confirm first

```
Add phone opens (web)
  | GET /auth/social-links -> step_up_methods contains "line"      (= a proof is required)
  | web LINE is supported here (rules under "Return handling")
  v
Sheet "Confirm it's you" -> member taps "Confirm with LINE"
  | 1. write the pending marker (sessionStorage): purpose, owner scope, return path, start time
  | 2. drop any old LIFF session (clearLineAuthState) unless its ID token is under 4 minutes old
  | 3. liff.login({ redirectUri: <LIFF origin>/auth/line-callback?intent=proof })        [page unloads]
  v
LINE login or its own session -> /auth/line-callback?intent=proof        (two loads: code redeemed, then final)
  | 4. spend the marker (read, then delete); same account scope; usable session
  | 5. liff.init() -> liff.getIDToken()          (null means openid is not granted: dead end, support path)
  | 6. client iat check (under 4 minutes); stale ends the attempt, no second redirect
  | 7. POST /auth/reauth/add-sign-in { purpose: "phone_add", line_id_token }  -> reauth_proof (10 min, single use)
  | 8. hold the proof in module memory only; clearLineAuthState(); soft navigate to the return path
  v
Add phone: number -> ONE SMS -> code -> POST /auth/firebase carries the held reauth_proof on the first attempt
```

### State: what crosses the redirect and what never does

| Item | Where | Crosses? | Rule |
| --- | --- | --- | --- |
| Pending marker: purpose, owner scope, return path, start time | `sessionStorage`, a new key beside `LINE_AUTH_RETURN_HREF_KEY` | yes | non-secret; written only by a tap; read once and deleted before use; ignored after 15 minutes so a slow LINE login (QR, 2FA) still works |
| LIFF session (access and ID token) | LIFF's `localStorage` (`LIFF_STORE`) | yes, LIFF's own | read only for the ID token on the return page; `clearLineAuthState()` after every proof attempt |
| LINE ID token | memory of the return page | no | sent once, in the body; never logged, stored or put in a URL |
| `reauth_proof` | module memory (a held proof) | no, created after the redirect | keyed by purpose and account; dropped after 9 minutes; taken once; cleared on sign out, account change and leaving the add flow |
| Number, SMS confirmation, Firebase `idToken` | module memory (`profilePhoneAttempt`) | never | unchanged; confirm first means they are created after the redirect |

### Fresh token rules

- The server decides (`iat` within five minutes, `sub` equals the main LINE id, burned once). The client check is UX
  only: decode the payload locally; refuse an `iat` older than 240 seconds or more than 60 seconds ahead.
- A warm LIFF session is reused only when its ID token is under 4 minutes old (the member just signed in with LINE).
  Then nothing leaves the page and the proof is traded in place, as on the phones. Otherwise the session is cleared
  before `liff.login()`.
- No automatic second redirect. A token that is still stale after a fresh login ends the attempt with "try again".
  `resumeLineLogin` never starts a login, so there is no loop.
- `SIGN_IN_MISMATCH` (LINE answered for another LINE account) clears LIFF state so the next try starts clean.

### Where step 1 runs

Confirm first where the member would lose something they cannot cheaply retype. Confirm on demand where the action is one tap.

| Purpose | Surface | s3c-1 |
| --- | --- | --- |
| `phone_add` | Add phone | confirm first (entry gate). Never offered on demand after the SMS |
| `social_link`, `line_link`, `telegram_link`, `minipay_link` | Profile link taps | on demand through the shared sheet; after the return, the next tap takes the held proof |
| `email_password_link`, `email_change` | forms with typed input and codes | not offered by web LINE in s3c-1; they keep their other ways or the support path. Input would be lost, and "`line` is listed" cannot tell whether the add route needs a proof, because `PHONE_ADD_STEP_UP_ENABLED` covers a first phone while `ADD_SIGN_IN_STEP_UP_ENABLED` covers every add route (`knowledge/delivery/kill-switches.md:29-30`) |
| `payout_wallet` | withdraw | out of scope: its app code sits under the founder-locked `withdraw` path |

While the entry gate is active, Send code stays disabled until a proof is held, and the SMS goes out only while that
proof has at least 4 minutes left (the server keeps it 10 minutes; a code entry takes seconds). Otherwise the page asks
to confirm again first, so a member is never stranded after an SMS with an expired proof. If the entry-gate call to
`GET /auth/social-links` fails, the page behaves as today (on demand, without web LINE).

### Return handling: `intent=proof` on `/auth/line-callback`

Every failure below clears the marker and the LIFF state, and says so in words, never by sending the member to login.

- No marker, a malformed marker, a purpose that is not allowed, or a marker older than 15 minutes: "start again". No server call.
- No session, or the account scope differs from the marker's: session-expired words. No server call.
- `getIDToken()` is null (`openid` not granted or not configured): the way cannot confirm. A LINE-only member lands on
  the support path, as native does today (`apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts:416-438`).
- The marker, not the URL, is the authority. `intent=proof` is only a hint, and a callback with no `intent` and no
  marker keeps today's sign-in behaviour byte for byte.
- `liff.init()` keeps `withLoginOnExternalBrowser` off, as today (`apps/app/src/auth/lineLogin.ts:553-584`), so LIFF
  never logs in on its own and skips our callback handoff.
- The return path is sanitized with `sanitizeCallbackPath` when written and again when used, as the sign-in and link
  paths do (`apps/app/src/auth/lineLogin.ts:142-161`).
- Single flight: the marker is deleted before the exchange. A reload or a second tab finds nothing, calls nothing and
  fails closed. Without this, a double submit would answer `FRESH_SIGN_IN_REQUIRED` after a success, because the
  server burns the token.
- After success, navigate with a soft `replace`. The hard document load used after a sign-in would drop the
  in-memory held proof.
- Support rule for the sheet: web LINE is offered only when LIFF is configured, the browser is not a restricted
  in-app browser, and the page origin is the origin LINE returns to. On an alias host the way is hidden and the
  member keeps their other ways or the support path. LINE's own browser gets "open GoGoCash in Safari or Chrome" with
  the existing breakout helper (`apps/app/src/account/socialLinkInAppBrowser.ts:119-132`) until s3c-2.

### Words

Reuse the shipped "Confirm with LINE" button words. New lines needed (English draft; Thai and Vietnamese need native
review, and member-facing wording is the founder's call): "Opening LINE", "This confirmation expired. Start again.",
"Confirmed with LINE. Add your number now.", "Open GoGoCash in Safari or Chrome to confirm with LINE."

## Security analysis

| Threat | Control | Pinned by |
| --- | --- | --- |
| T1 Copied GoGoCash session used from another device | server needs a LINE ID token for the account's main LINE id, minted in the last five minutes, used once (`apps/api/src/auth/auth.service.ts:2703-2743`) | existing `apps/api/src/auth/line-reauth-proof.spec.ts` |
| T2 Unlocked browser that is also signed in to LINE | not required by A: LINE may re-issue a token from its own session without a login screen. Same server check as the phones. B closes it. U1 measures it | accepted risk, stated in the PR |
| T3 Forged or injected callback (login CSRF) | needs a marker set by a tap in this tab; LIFF checks its own state; a token for another LINE account fails the `sub` match | render test: callback with no marker calls nothing |
| T4 Replay of a token or proof | server burn; proof is single use, member bound and purpose bound; the client keeps neither beyond memory | existing server specs; new test: second load calls nothing |
| T5 Open redirect through the return path | `sanitizeCallbackPath` at write and at use | unit test with hostile paths |
| T6 Return to the wrong origin | the way is hidden unless the page origin is the return origin | unit test: alias host hides the way |
| T7 Stale or foreign LIFF session supplies a token | client `iat` check, clear before login, `SIGN_IN_MISMATCH` clears | unit tests: 239 s accepted, 241 s refused |
| T8 Tokens left at rest in `localStorage` | `clearLineAuthState()` after every proof attempt, success or not | render test: no `LIFF_STORE` key after |
| T9 Double submit or two tabs | marker spent before use; single flight | render test |
| T10 Redirect loop | no automatic second redirect; `resumeLineLogin` never logs in | render test: one `liff.login` at most |
| T11 Account switch mid trip | owner scope checked on return and again when the held proof is taken | render test |
| T12 Console misconfigured (`openid` off) | null ID token means the way is unavailable, never a silent success | render test |
| T13 Secrets in logs, URLs, analytics | none of token, proof, code or number is written anywhere | grep test on the new module |

## What changes where

- App, JavaScript only, reaches the web with the next promote (phones unchanged): `apps/app/src/auth/lineLogin.ts`
  (`getIDToken` in the `LiffSdk` type, proof start and return helpers), a new small module beside it for the pending
  marker and the held proof, `apps/app/src/screens/CustomerLineAuthCallbackScreen.tsx` (the `intent=proof` branch),
  `apps/app/src/auth/addSignInProof.ts` (the web support rule),
  `apps/app/src/screens/guide/profileInfo/addSignInStepUpFlow.ts` and
  `apps/app/src/screens/guide/profileInfo/useAddSignInStepUp.tsx` (web `signInWithLine` starts the redirect;
  `requestProof` takes a held proof first), `apps/app/src/screens/CustomerProfilePhoneScreen.tsx` (entry gate, held proof
  on the first attempt) and the message files, starting with `apps/app/src/messages/mobile-overlay.en.json`
  (the `th` and `vi` files too).
- Server: nothing for A.
- LINE console: `openid` on the web LIFF app, staging first. A founder step.
- New env var or switch: none. The way exists only while a step-up switch is on.
- Founder-locked paths: none touched. `payout_wallet` is excluded because its code is locked.

## Test plan (RED first)

Existing homes: `apps/app/src/__tests__/line-login.test.ts`, `apps/app/src/__tests__/customer-line-auth-callback.render.test.tsx`,
`apps/app/src/__tests__/line-link-step-up.render.test.tsx`, `apps/app/src/__tests__/add-sign-in-step-up-line.render.test.tsx`,
`apps/app/src/__tests__/add-sign-in-step-up-flow.test.ts`, `apps/app/src/__tests__/customer-profile-phone.render.test.tsx`.

1. Marker: set, read once, gone after read, expires at 15 minutes, malformed refused, purpose allowlist, hostile return path sanitized.
2. Held proof: taken once; dropped at 9 minutes; other account or purpose gets nothing; cleared on sign out.
3. Fresh rule: 239 s accepted, 241 s refused, 61 s ahead refused, no `iat` refused.
4. Support rule: web LINE true only with LIFF configured, not a restricted browser, and the page origin equal to the return origin. Phones unchanged.
5. Return with marker and token: exactly one `POST /auth/reauth/add-sign-in` with `purpose` and `line_id_token`, and no LINE access token anywhere.
6. Return with no marker, wrong account, expired marker, or null token: no POST; marker and LIFF state cleared.
7. Reload after the marker is spent: no POST. Stale token: no second `liff.login`. `SIGN_IN_MISMATCH`: LIFF state cleared.
8. Add phone: when `line` is listed and web LINE is supported, the sheet opens before the number step, no SMS is sent until a proof is held,
   the first `linkVerifiedPhone` carries `reauthProof`, and one SMS goes out in total.
9. Regression pin: a sign-in callback with no `intent` and no marker behaves exactly as before.

Mutants: break each guard in turn (marker spend order, owner scope, the `iat` bound, the origin rule, clear after proof, soft versus
hard navigation) and see a test go red; compare test counts with a clean run. Run under `TZ=UTC`, `TZ=Asia/Bangkok` and
`TZ=America/Los_Angeles`. A real LINE round trip, the token's `amr` and iOS Safari storage across the LINE hop cannot be proven in
vitest: they are U1 and U5.

## Slices

- s3c-1 (M, JavaScript only): everything above. If it passes about 400 counted lines, split into (a) helpers, marker, held proof and
  the callback branch with tests, then (b) the sheet, `requestProof` and add-phone wiring with tests.
- s3c-2 (S, only after U3): LINE's own browser and Mini App. No redirect in the LIFF browser, but token age at launch is unknown.
- s3c-3 (S, optional, a public API change so the founder's call): a `step_up_required` field on `GET /auth/social-links`, so the
  email and password link and the email change can confirm first too.
- s3c-H (L, only if B is chosen): direct LINE Login with `prompt=login`, a server nonce bound to member and purpose, PKCE, and a
  new exchange route holding a Login-channel secret. It can run in a popup, which removes the redirect problem altogether.

## Founder gates (before any switch goes on)

1. LINE console: `openid` on the web LIFF app, staging first, then production. Test a normal LINE web sign-in on staging after the
   change (U2). `LINE_CHANNEL_ID` already has to match the LIFF channel for sign-in to work.
2. Browser checks on Safari (iPhone), Chrome (Android) and desktop Chrome: the flow completes in under a minute; record `amr` (U1); an
   alias host hides the way; back button and reload fail closed.
3. Thai and Vietnamese review of the new lines.
4. The gates already on the card stay: the Android and iOS device checks, `LINE_NATIVE_CHANNEL_ID` on staging and production, the LINE
   console provider check for channel 2009098578, and the support runbook reading ready
   (`docs/runbooks/support-required-confirm-member.md:21` says why the step-up exists: to stop someone who holds the member's unlocked
   app, which is also the limit of A).

## UNVERIFIED

- U1. What LINE does when `liff.login()` runs in a browser that already has a LINE session: a login screen, or a silent re-issue. LIFF
  documents no option to force a screen. Check: on staging, with a browser signed in to LINE, run the flow and decode only `amr` and
  `iat` of the token locally (never paste a token anywhere). `pwd` or `lineqr` means a screen was shown; `lineautologin` means silent.
- U2. Whether adding `openid` to the web LIFF app adds a consent step to existing LINE web sign-ins. Check: staging, a fresh browser
  profile, sign in with LINE before and after the scope change, and confirm sign-in still completes.
- U3. In LINE's own browser, whether the ID token is re-issued at every `liff.init()` and how old it is after the app has been open for
  six minutes. The LIFF reference says the SDK gets an ID token when `liff.init()` runs and is silent on refresh. Check: on a phone
  inside LINE, open GoGoCash, wait six minutes, decode `iat` of `liff.getIDToken()` and compare it with the open time.
- U4. What `liff.logout()` clears beyond LIFF's own storage. The reference says only "Logs out". The design does not depend on it,
  because `clearLineAuthState` sweeps `LIFF_STORE` itself. Check: after a proof, list `localStorage` keys starting with `LIFF_STORE`
  in the browser console; expect none.
- U5. Hosting and storage. Whether `sessionStorage` survives the LINE hop on iOS Safari when LINE returns through another browser
  context, and which hosts LINE-only members really use. `resolveLineLoginOrigin` canonicalizes only the provider-auth paths, and
  LIFF requires the return URL to begin with the Endpoint URL. Check: iPhone Safari and LINE's browser, start from each, confirm the
  marker is present on return (absent must fail closed); then compare the Endpoint URL in the LINE console with the app host members use.
- U6. Whether LINE's token endpoint accepts a PKCE-only exchange without the channel secret for a web-only channel. The reference page
  does not say. It matters only for B. Check: LINE's PKCE guide, or one call from a throwaway staging channel.
- U7. That the production LIFF channel id equals the production `LINE_CHANNEL_ID`. The value was not read. Web LINE sign-in working in
  production implies it. Check: compare the two ids in the console and in Railway (ids only, no secrets).

## Out of scope

Telegram's Mini App step (s3e), a MiniPay Profile link client, turning any switch on, the withdraw wallet proof, and any LINE console or
Railway change.

## Sources

Checked 13 Nov 2026.

- LIFF reference, https://developers.line.biz/en/reference/liff/ : `liff.login()` takes only `redirectUri`, which must begin with the
  Endpoint URL, and no `prompt`, `max_age` or `nonce`; `liff.logout()` is documented as "Logs out"; `getIDToken()` needs `openid` in the
  LIFF scope and is valid one hour; in an external browser the token arrives after `liff.login()`, the user's login and `liff.init()`.
- ID token, https://developers.line.biz/en/docs/line-login/verify-id-token/ : claims `iss`, `sub`, `aud`, `exp`, `iat`; `auth_time`
  only when `max_age` was sent; `nonce` only when sent; `amr` values `pwd`, `lineautologin`, `lineqr`, `linesso`, `mfa`.
- Authorization request, https://developers.line.biz/en/docs/line-login/integrate-line-login/ : `prompt` takes `consent`, `none`
  or `login`; `max_age`, `nonce`, `state` and PKCE `S256` exist on the direct authorize endpoint.
- Token endpoint, https://developers.line.biz/en/reference/line-login/ : client credentials go in the body or a Basic header; the page
  does not say a web app can skip the secret.
- In the repo: `docs/line-login-channel.md:86-91` (callback URL and the LIFF scope `profile`, `openid` already documented for staging).
