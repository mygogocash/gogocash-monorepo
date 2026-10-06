# Maintenance refusal: contract and app rollout (#3041)

During a maintenance window the API refuses writes (#3040). This page fixes the
shape of that refusal and records how the customer app learns it. The app side
ships first, by OTA, because OTA adoption takes weeks.

## The contract

The single source is `packages/contracts/src/maintenance.ts`.

| Part                                         | Value                                                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Refused write                                | Status `503`                                                                                                   |
| Refused mint or click-out (the routes below) | Status `504`, never `503`                                                                                      |
| Header                                       | `Retry-After: n`                                                                                               |
| Body                                         | `{statusCode, message, code: "MAINTENANCE", retry_after_seconds: n, timestamp, path}`, with `n` from 1 to 3600 |

The mint and click-out family is `POST /affiliate/tracking-link`,
`POST /affiliate/tracking-link/status`, `POST /involve/xtra-click` and
`POST /involve/manual-click`.

- **The code is `MAINTENANCE`, in capitals.** The app keeps a body `code` only
  if it is SCREAMING_SNAKE, and the API's exception filter drops any code it
  does not allowlist. A lowercase `maintenance` would never reach a screen.
- **Why the mint family is not 503.** Installed apps read a mint 503 as the
  permanent reservation fence and send the member home with a "not offering
  cashback" toast. Apps without this update read a 504 as a retryable provider
  error instead.
- **The app matches the code, not the status.** Any 5xx carrying
  `MAINTENANCE` counts, so the app stays correct whichever 5xx the edge rule
  emits. The edge maintenance rule must still emit the same body and the same
  status split.
- **Session refresh.** The server exempts `POST /auth/refresh` (#3040). As a
  second line of defence, the app keeps the session if a refresh is refused
  for maintenance.
- **Reads that use POST (open item for #3040).** The app loads some account
  data with POST: `POST /withdraw/check` (the wallet balance),
  `POST /withdraw/list-check`, `POST /withdraw/check-my-cashback`,
  `POST /withdraw/preview-fee`, `POST /withdraw/coupons/lookup` and
  `POST /offer/my-offers`. A rule that refuses every non-GET refuses these
  too, and members cannot see their balance during the window. #3040 should
  exempt each one that it confirms is read-only. Until then, the app shows the
  maintenance sentence with **Try again** in place of the data.
  `POST /golink/preview` (`apps/api/src/golink/golink.controller.ts`, the
  GoGoLink paste preview and, behind its flag, the server decision) is refused
  too. The app shows no maintenance sentence for it: it reads the refusal as an
  empty preview, so a full product or shop link still matches without its
  title and image, and a short link fails closed with the existing "We
  couldn't check where this link leads." notice. It is a candidate for
  `@MaintenanceExempt()` if #3040 confirms it is read-only.

## What the app shows

All flows use one English string, with Thai and Vietnamese in the mobile
overlay catalogs:

> GoGoCash is having a short maintenance break. Please try again in a few
> minutes.

| Flow                                                       | Behaviour                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shop Now: mint, mint status poll, Xtra click, manual click | The redirect wall shows the maintenance sentence and a **Try again** button. The member stays on the shop, and no Error Tracking issue is opened. |
| GoGoLink: mint, manual click, Xtra click                   | A toast shows the maintenance sentence. There is no **Try again** button, as with every GoGoLink failure toast: the member pastes the link again. |
| Withdraw, and saving a payout method                       | Inline maintenance copy. The Withdraw or Save button is the retry, and no Error Tracking issue is opened.                                         |
| Account data loads (wallet balance, transactions, offers)  | The load's error state shows the maintenance sentence, never the server's English, with **Try again**.                                            |
| Profile: Personal Information save and account settings    | Maintenance copy. The form keeps what the member typed, so tapping Save again is the retry.                                                       |
| Session refresh                                            | The member stays signed in. The request that needed the refresh fails with the maintenance refusal, so its screen shows the handling above.       |
| Background polls and loaders (Terms status, catalog)       | Treated as expected, like offline or an expired session, so no Error Tracking issue is opened.                                                    |

## OTA or native build

**Decision: ship as an OTA update**, following
[OTA versus native rebuild](../../knowledge/delivery/ota-vs-native.md). The
change is JavaScript and TypeScript only, in `apps/app/src` and
`packages/contracts`. It adds no native module, config plugin or Expo SDK
change, and no `EXPO_PUBLIC_*` value that native config reads.

- **Reach.** `runtimeVersion` follows `appVersion`, and the source is at
  1.0.10, so the update reaches only 1.0.10 binaries. The production OTA
  wrapper refuses to publish unless FINISHED 1.0.10 builds exist on both the
  `production` and `production-closed` channels.
- **Older binaries.** Apps at 1.0.9 or earlier never receive this update. They
  depend on the server side of the contract: the 504 mint status puts them in
  the retryable provider state, and the refresh exemption keeps them signed in.
- **Adoption.** Updates are checked on launch and applied on the next cold
  start, so a member needs two launches. The adoption clock starts at the
  production publish, not at the merge. #3040 stays off in production until a
  founder-set adoption threshold is met.

### Founder steps

1. Review the Thai and Vietnamese copy, or have a native speaker review it.
2. Confirm that 1.0.10 store builds are FINISHED on `production` and
   `production-closed`. If they are not, cut 1.0.10 first.
3. Merge, then promote main to preview to production.
4. On the commit to publish, run `npm run check:provenance` and
   `npm run check:hidden-code`. The OTA bundle is built from that tree.
5. Publish:
   `npm run mobile:ota:production -- production "fix(app): maintenance is retryable"`,
   then the same command with `production-closed`.
6. Set the adoption threshold and record it in the migration ledger (#3043).
