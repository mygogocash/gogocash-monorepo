# GoGoTrack Android production mode

## Decision

GoGoTrack has two Android capabilities that must not share one rollout flag:

1. **Catalog mode** is safe for Google Play production. It reads the authenticated
   provider-backed merchant catalog, shows supported apps and cashback rates, and
   sends the customer to GoGoLink to create an attributable link manually.
2. **Automatic mode** is restricted to internal non-production builds. It uses
   Android Usage Access and the GoGoTrack foreground monitor to identify a
   supported shopping app and offer an activation prompt.

The production app must never present permission, background-monitoring, or
automatic-activation controls when its native manifest does not contain those
capabilities.

## Capability matrix

| Platform and channel                               | Surface   | UsageStats detector | Activation path           |
| -------------------------------------------------- | --------- | ------------------- | ------------------------- |
| Android production channels                        | Catalog   | Not packaged        | GoGoLink manual start     |
| Android preview/development with detector flag `1` | Automatic | Packaged            | Native detection prompt   |
| Android preview/development with detector flag `0` | Hidden    | Not used            | None                      |
| iOS                                                | Hidden    | Unsupported         | GoGoLink remains separate |
| Production web                                     | Hidden    | Unsupported         | GoGoLink remains separate |

`EXPO_PUBLIC_ENABLE_GOTOTRACK` continues to control the native detector build.
Production EAS profiles keep it at `0`, which makes the config plugin strip
`PACKAGE_USAGE_STATS` and the special-use foreground service from the manifest.

`EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG` controls the production catalog surface.
Production profiles pin it to `1`; every other value keeps the surface hidden.
The catalog flag never enables native monitoring.

The flag must exist in both release planes: production profiles in `eas.json`
for native builds and the remote EAS `production` environment for OTA bundles.
Build and OTA preflights reject a missing or non-`1` value before publication.

## Customer behavior

The production GoGoTrack hub fetches `GET /gototrack/merchants`. That endpoint is
authenticated and returns enabled rows only. A provider-unverified or disabled
row therefore cannot appear in the app. The hub shows the live merchant count,
brand name, and mapped cashback rate, then links to a merchant detail page.

The production call to action opens `/golink`. Customers paste a store or product
URL there so GoGoCash can mint the attributable affiliate link before the
shopping app opens. The UI explicitly says that automatic detection is not part
of the Play build.

Detector-only routes are fail-closed in catalog mode:

- `/gototrack/onboarding`, `/gototrack/permissions`, and `/gototrack/settings`
  redirect to the catalog hub.
- `/gototrack/activate` rejects stale native activation links and redirects to
  the catalog without calling the activation money path.
- The root background-prompt bridge performs no native synchronization.

## Merchant rollout boundary

As of the 2026-08-14 production rollout, the catalog contains 32 recognized
Android identities. Thirty provider-mapped rows are enabled. TikTok Shop and
Trip.com remain disabled and are absent from the customer response until a
payable provider relationship is verified.

Adding another merchant still requires the guarded backend sequence:

1. Verify the official Android package identity and provider offer ownership.
2. Seed the merchant disabled.
3. Generate and review the mapping plan.
4. Apply the exact approved plan and audit persisted IDs and cashback rate.
5. Enable only the verified merchant selector.

### Trip.com re-link, 4216 to 5103 (#3668)

Involve retired Trip.com offer 4216 / merchant 103062 on 2026-08-22, and the
seed now names offer 5103. The seed never rewrites ids on an existing row, so
`scripts/migrate-gototrack-tripcom-offer.ts` moves the one `trip-com` row from
the retired pair to 5103. It reads the merchant id and cashback rate from the
live 5103 offer. It refuses any other stored pair, zero or several rows, and a
failed catalogue read. It never changes `enabled`.

Read-only dry run on the production API service (step 2, run by the founder):

```bash
railway ssh -p "$P" -s gogocash-api -e production \
  "cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/migrate-gototrack-tripcom-offer.ts --dry-run"
```

Expect `Action: migrate` with `network_merchant_id: 103949`. Apply only after
reviewing that plan:
`npm run migrate:gototrack-tripcom-offer:apply -- --confirm-target=<hosts>/<db>`.
Enabling Trip.com is a separate step after the apply has been audited.

UI code must not manufacture or append brands locally. The production database
and authenticated merchant endpoint remain the source of truth.

## Release verification

Treat these as separate receipts:

1. **Code:** capability tests prove production catalog mode cannot call automatic
   activation or background synchronization.
2. **Native artifact:** the production AAB manifest must not contain
   `PACKAGE_USAGE_STATS` or the GoGoTrack special-use foreground service.
3. **Backend:** the production merchant audit must match the approved mapping
   plan and return only enabled rows.
4. **Device:** a signed-in Play build must open `gogocash://gototrack`, display
   the live catalog count, and route the manual CTA to GoGoLink.
5. **Money path:** a real GoGoLink click and provider conversion remain a
   separate end-to-end acceptance test.
