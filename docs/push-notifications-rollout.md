# Push notifications rollout and rollback

Push and campaigns ship dark. Do not set real credentials from this runbook, and
do not use production as a smoke-test target.

## Controls

- `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS`: client permission/registration UI.
  Only literal `1` enables it; unset, whitespace, `true`, and every other value
  disable it.
- `PUSH_ENABLED`: server master send and reconciliation brake. Only literal `1`
  enables.
- `PUSH_INTERNAL_USER_IDS`: internal-first transactional cohort. Exact lowercase
  Mongo ObjectIds, comma-separated without whitespace, maximum 100. Empty or
  malformed admits nobody.
- `PUSH_ENABLED_MARKETS`: transactional external cohort. Exact uppercase
  compiled market codes, comma-separated without whitespace. One malformed or
  unknown entry invalidates the whole market list. A valid internal list remains
  independent.
- `NOTIFICATION_CAMPAIGNS_ENABLED`: campaign-only send/drain brake. Only literal
  `1` enables. It cannot enable transactional push.
- `CRON_ENABLED`: scheduler ownership. Set explicitly so exactly one Railway
  service owns push retries, Expo receipts, and scheduled campaigns.
- `PROMO_QUIET_HOURS` (default `21-9`) and `PROMO_PUSH_DAILY_CAP` (default
  `1`): pacing for promotional campaign pushes only. See "Promotional push
  pacing" below.
- `LINE_NOTIFY_ENABLED`: transactional notifications over LINE. Only literal
  `1` enables; ships off. See "LINE transactional channel" below.

Configuration names only:

- Public: `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS`,
  `EXPO_PUBLIC_VAPID_PUBLIC_KEY`.
- Server configuration: `PUSH_ENABLED`, `PUSH_INTERNAL_USER_IDS`,
  `PUSH_ENABLED_MARKETS`, `NOTIFICATION_CAMPAIGNS_ENABLED`, `CRON_ENABLED`,
  `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `PROMO_QUIET_HOURS`,
  `PROMO_PUSH_DAILY_CAP`, `LINE_NOTIFY_ENABLED`.
- Server secrets: `EXPO_ACCESS_TOKEN`, `VAPID_PRIVATE_KEY`,
  `LINE_MESSAGING_CHANNEL_TOKEN` (already used by the support inbox).

## Delivery rules

### Tap paths

Every transactional push carries `path`, which the native app reads from
`data.path`. It is the same destination as the member's Activity row for that
event (`resolveNotificationActivityPath` in
`packages/contracts/src/notification-activity.ts`): money and quest events open
`/wallet`, referral events `/referral`, and security events `/language`
(Account Settings). Campaign pushes keep their own path.

### Promotional push pacing

Applies only when a `promotional` campaign batch would send a push. Service
updates, transactional pushes, and promotional email or feed-only batches are
never held. All times are Asia/Bangkok (fixed UTC+07:00), never the server
timezone. Rules live in
`apps/api/src/notification-campaign/promo-push-policy.ts`.

- Quiet hours: a batch leased inside `PROMO_QUIET_HOURS` (default 21:00 to
  09:00) is parked until the window ends, before any member is claimed, so it
  is deferred and not dropped. The scheduled campaign shows `sending` while it
  waits. The decision is per batch at lease time; a push retry queued just
  before 21:00 can still land within the retry window (about 8 minutes).
- Daily cap: at most `PROMO_PUSH_DAILY_CAP` (default 1) promotional pushes per
  member per Bangkok calendar day. Slots are unique keys
  (`promo_push_cap:<day>:<user>:<n>`) in `notificationdeliveries`, so the cap
  reuses that collection's existing unique `idempotency_key` index. A member
  over the cap is still claimed for the campaign and recorded with
  `push_status: skipped_daily_cap`; their email and feed item still go. A slot
  is handed back when the push reached no device.
- Malformed values fall back to the defaults, never to "no quiet hours".

### Promotional consent

`notificationpreferences.marketing_in_app_enabled` is now declared on the
schema and written by `PATCH /notifications/preferences` with
`{ "marketingInApp": true | false }`. `GET` returns it as `marketingInApp`
(`enabled` is false until the member opts in). The field has no stored default
on purpose: `PROMO_UPDATES_CONSENT_MODE=opt_out` reads a stored `false` as "said
no", so a row created by another toggle must not invent one. Campaign reads are
unchanged.

### LINE transactional channel

With `LINE_NOTIFY_ENABLED=1` and `LINE_MESSAGING_CHANNEL_TOKEN` set, a member
with a linked `User.id_line` and `line_enabled: true` receives each
transactional catalog event as one LINE Messaging API Push, plain text from the
copy catalog in their language. At most once per occurrence
(`<event>:line:<occurrenceId>` in `notificationdeliveries`), never throws, and
never changes the email result. `alwaysSend` security events still need the
LINE opt-in.

- Never promotional, campaign, broadcast or multicast
  (`knowledge/compliance/phase-1-channels.md`). Only `NotificationService`
  imports the LINE transport, and a spec enforces that.
- `PATCH line: true` is accepted only when the flag is on, the token is set,
  and the member has `id_line`. Otherwise it is refused as before. With the
  flag off, `GET` reports LINE exactly as before (`comingSoon: true`).
- Each Push counts against the LINE OA monthly message quota, and reaches only
  members who have added the Official Account as a friend.
- Do not enable before compliance confirms transactional LINE messages are in
  scope: the phase-1 policy still describes LINE OA as CS-only.

## Rollout

Native compatibility boundary: `expo-notifications` first ships in app/runtime
`1.0.5`. Runtime policy follows the app version, so never publish this JS to a
`1.0.4` runtime/channel. Produce and validate new iOS and Android EAS binaries
before any `1.0.5` OTA; an OTA alone cannot install the native module.

**Push Notifications is enabled on the App ID `co.gogocash.app`, and has to be.**
This was previously parked on the belief that leaving the checkbox off was free.
It is not. `expo-notifications` is listed **unconditionally** in the
`app.config.js` plugins array, and that plugin writes `aps-environment` into the
entitlements of every IPA from `1.0.5` onward. There is no equivalent of
`withOptionalAppleSignInEntitlement` for APNs, so nothing strips the key back
out. An App ID without the capability yields a provisioning profile without it,
the binary then claims an entitlement the profile does not grant, and the build
fails to **sign** — which is what happened to iOS `1.0.5 (30)`
(`a133e2f4-17e1-4a37-a444-3c43aec3d885`, 2026-09-02). That failure was read as a
`production-push-internal` problem; it was not. Plain `production` hits the same
wall, because the entitlement does not depend on the build profile.

Enabling the capability is therefore a prerequisite for **any** iOS build at
`1.0.5` or later, and says nothing about whether push ships.

**What actually keeps push dark** is the control surface above:
`EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS` gates the client permission and
registration UI, `PUSH_ENABLED` gates the server, and the dogfood build stays on
its own `production-push-internal` channel. Store profiles keep the client flag
at `"0"`. Do not read the enabled capability as permission to flip either flag.

Only **Push Notifications** is enabled on the App ID. Broadcast Capability,
Communication Notifications, and Time Sensitive Notifications are deliberately
off — `expo-notifications` writes none of their entitlements, so they would be
unused capability surface.

> **Running these inside the API container.** `MONGO_URI` points at
> `*.railway.internal`, which resolves only inside Railway's private network, so
> a migration against real data is run in the `gogocash-api` image over
> `railway ssh`. **That image no longer ships npm** — its vendored
> tar/brace-expansion/ip-address/undici were a Trivy finding surface our
> lockfile cannot reach, including a CRITICAL. Use the form the npm script
> aliases, which takes flags directly with no `--` separator:
>
> ```sh
> cd /app/apps/api
> node -r ./scripts/register-swc-runtime.cjs scripts/migrate-push-device-index.ts
> ```
>
> The `npm run …` form below is unchanged on a developer machine.

1. Run the push-device identity audit against the intended database:

   ```sh
   npm run migrate:push-device-token-index -w gogocash-api
   ```

   Review the sanitized target, masked duplicate tokens, and `ready`. The tool
   never chooses a duplicate owner or deletes a row.

2. Apply only after the dry run is reviewed:

   ```sh
   npm run migrate:push-device-token-index -w gogocash-api -- --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
   ```

3. Configure the public/config/secret variable names above in the appropriate
   environments. Keep `PUSH_ENABLED=0`,
   `NOTIFICATION_CAMPAIGNS_ENABLED=0`, and both rollout lists empty.
4. Deploy dark. Verify the receipt and campaign indexes can be created exactly.
   Their schemas keep `autoIndex:false`; the first relevant action calls
   `createIndexes()` and fails closed if the unique/lease indexes conflict.
   There is no automatic deletion or conflict repair.
5. Enable the client UI on the `production-push-internal` EAS profile (isolated
   OTA channel, flag `"1"`). Android is EAS internal; iOS is store-signed for
   TestFlight only. Store profiles stay `"0"`. Do not OTA `"1"` onto the
   production channel — that spends the OS prompt for every Play 1.0.5 user.
   Set only `PUSH_INTERNAL_USER_IDS`, then `PUSH_ENABLED=1`. Keep campaigns off.
6. Complete the real-device checks below and observe provider rejection,
   retry/quarantine, duplicate-claim, and device-prune signals.
7. Set `PUSH_ENABLED_MARKETS` to one exact market. Observe before adding another
   market. Never use lowercase, padding, blank entries, or uncompiled codes.
8. Keep campaigns off until an admin preview and the independent audit below
   agree. Then enable `NOTIFICATION_CAMPAIGNS_ENABLED=1` on the one cron owner.

## Campaign audience cross-check

The admin preview and fan-out both use `buildCampaignAudienceFilter`.
Independently run the read-only count plus grouped aggregation:

```sh
npm run audit:notification-campaign-audience -w gogocash-api -- --campaign-id=<campaign ObjectId>
```

The receipt reports `audience_count`, an independent `cross_check_count`,
`counts_match`, and non-PII counts by market, country, and membership tier. It
has no apply/send mode and exits non-zero on disagreement. Compare
`audience_count` with the admin preview before enabling campaigns.

A scheduled save must carry that fresh preview count. At the due time the leased
poller recounts through the shared filter. Any difference moves the campaign to
`review_required`; an operator must preview and save again or send manually.

## Index and state ownership

- `pushdevices.uniq_push_device_token`: operator dry-run/apply above.
- `push_outbox.uniq_push_outbox_idempotency_key` plus dispatch/retention
  indexes: created and verified through `createIndexes()` before any retry row
  is enqueued. Setup is cached per process, reset after failure, and retry
  enqueue fails closed while the index is unavailable.
- `expo_push_receipts.uniq_expo_push_receipt_id` plus reconciliation/retention
  indexes: created fail-closed before an Expo send.
- Campaign outbox/recipient unique indexes and the
  `notification_campaigns_schedule_due` lease index: created fail-closed before
  a manual or scheduled send.
- Receipt states: `pending -> leased -> completed`; unavailable/transient
  receipts use `leased -> retryable -> leased` with bounded backoff. Exhaustion
  becomes `quarantined`. `DeviceNotRegistered` deletes the referenced device and
  completes the receipt.
- Scheduled campaign states: `scheduled -> leased fields -> sending -> sent`.
  Count drift, missing approval, or exhausted scheduler errors becomes
  `review_required`. Recipient uniqueness remains `(campaign_id,user_id)`, so
  double execution and replay cannot duplicate recipients.

## Rollback

1. Set `NOTIFICATION_CAMPAIGNS_ENABLED=0` to pause campaign starts, due
   schedules, and in-flight campaign outbox leasing.
2. Set `PUSH_ENABLED=0` to stop transactional sends, push retries, and Expo
   receipt lookups immediately.
3. Clear `PUSH_ENABLED_MARKETS`; clear `PUSH_INTERNAL_USER_IDS` if internal
   testing must also stop.
4. Set `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS=0` in the next web/native build or
   compatible OTA to remove new opt-ins. Existing device registrations remain
   inert and user `push_enabled` preferences are not erased.
5. Set `LINE_NOTIFY_ENABLED=0` (or unset it) to stop LINE sends immediately.
   Stored `line_enabled` choices are kept and LINE reads as "coming soon" again.
6. Do not drop indexes or collections during rollback.

## Real-device acceptance

Use staging, one internal allowlisted test account, and one unique transactional
occurrence. Never use a production or billable blast.

- iOS native: install a development/preview build (not Expo Go), open Account
  Settings, tap **Turn on notifications**, grant permission, trigger one staging
  event, verify one localized notification and safe in-app navigation, then turn
  notifications off and verify a second unique event is silent.
- Android native: repeat on a Play-services device and verify permission denial
  stays opted out, retry after enabling permission in system settings, one
  delivery, and no duplicate on repeated dispatch.
- Desktop installed PWA: install the HTTPS PWA, opt in from Account Settings,
  verify delivery while closed/backgrounded, safe navigation, and subscription
  rotation re-registration while an authenticated tab is open.
- iOS Safari installed PWA: add the HTTPS app to the Home Screen first, launch
  the installed app, opt in there, and verify delivery/navigation. A normal
  Safari tab is expected to report unsupported.

Current implementation receipt: all four checks are **SKIPPED** because this
coding environment exposes no physical iOS device, Android device, installed
desktop PWA, or installed iOS Home Screen PWA. No device pass is claimed.
