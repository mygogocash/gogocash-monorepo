# Sentry on EAS native builds

**Policy (2026-07-28):** GoGoCash does **not** use Sentry for the customer
app. Leave `EXPO_PUBLIC_SENTRY_DSN` unset. `initObservability()` only calls
`Sentry.init` when `sentryDsn` is non-empty
(`apps/app/src/observability/client.ts`).

Do **not** put a shaped placeholder DSN in `eas.json` (e.g.
`REPLACE_WITH…@o0.ingest.sentry.io/0`). A well-formed fake still passes the
non-empty gate and calls `Sentry.init` against a nonexistent project.

Product analytics and crash/error signal for native go through **PostHog**
(see `docs/posthog-native-verification.md` and #1124 L0-06).

## If Sentry is ever re-enabled

| Variable                 | Source                             |
| ------------------------ | ---------------------------------- |
| `EXPO_PUBLIC_SENTRY_DSN` | Sentry project → Client keys (DSN) |

Set on the EAS **environment** (never inline in `eas.json`):

```bash
cd apps/app
eas env:set --name EXPO_PUBLIC_SENTRY_DSN --value 'https://…@….ingest.sentry.io/…' \
  --visibility sensitive --environment production --non-interactive
```

## Source maps (EAS Build)

Only relevant if Sentry is re-enabled. Configure `SENTRY_AUTH_TOKEN` via EAS
secret (not a `$` placeholder in `eas.json`).

## Web

Railway `@gogocash/mobile` leaves `EXPO_PUBLIC_SENTRY_DSN` unset in production
(aligned with this policy).
