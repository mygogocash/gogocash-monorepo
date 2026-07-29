# Sentry on EAS native builds

**Policy (2026-07-29):** production-backed closed testing requires Sentry
runtime crash reporting and source-map upload. Preview/staging may remain
disabled. `initObservability()` calls `Sentry.init` only when `sentryDsn` is
non-empty (`apps/app/src/observability/client.ts`).

Do **not** put a shaped placeholder DSN in `eas.json` (e.g.
`REPLACE_WITH…@o0.ingest.sentry.io/0`). A well-formed fake still passes the
non-empty gate and calls `Sentry.init` against a nonexistent project.

Product analytics and handled-exception correlation continue through
**PostHog** (see `docs/posthog-native-verification.md` and #1124 L0-06).

## Runtime configuration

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

The `production-closed` profile sets `SENTRY_DISABLE_AUTO_UPLOAD=false`.
Configure `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, and `SENTRY_PROJECT` through the
EAS production environment (never as `$` placeholders in `eas.json`). The
production mobile preflight refuses the build when any are missing.

## Web

Railway `@gogocash/mobile` leaves `EXPO_PUBLIC_SENTRY_DSN` unset in production
(aligned with this policy).
