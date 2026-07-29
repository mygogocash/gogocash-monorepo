# Sentry on EAS native builds

**Founder policy (2026-07-28): Sentry is not used for the v1 store launch.**

- Keep `EXPO_PUBLIC_SENTRY_DSN` unset in EAS and Railway.
- Keep `SENTRY_DISABLE_AUTO_UPLOAD=true` in every EAS profile.
- Do not configure Sentry auth tokens or source-map upload credentials.
- Production build preflight rejects a DSN or enabled upload.

The dependency remains dormant because `initObservability()` only calls
`Sentry.init()` when a non-empty DSN is present. Product analytics and handled
error correlation continue through consent-gated PostHog; see
`docs/posthog-native-verification.md`.

Changing this policy requires a reviewed follow-up that updates runtime
configuration, privacy declarations, payload-redaction tests, source-map
handling, and installed-artifact acceptance together.
