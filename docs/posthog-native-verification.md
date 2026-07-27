# PostHog native verification

Native builds use `posthog-react-native` with keys from `EXPO_PUBLIC_POSTHOG_KEY` and `EXPO_PUBLIC_POSTHOG_HOST`, inlined at **EAS build time** from **EAS secrets / environment variables on expo.dev** — not from `$VAR` placeholders in `eas.json`.

## EAS setup

```bash
cd apps/app
eas secret:create --name EXPO_PUBLIC_POSTHOG_KEY --value ... --type string
eas secret:create --name EXPO_PUBLIC_POSTHOG_HOST --value https://us.i.posthog.com --type string
```

`eas.json` profiles do **not** embed PostHog keys.

For **OTA updates**, PostHog keys are inlined by `eas update` from the EAS
environment / secrets on expo.dev (same names as above). The old GitHub Actions
lanes that did this (`deploy-app-native-eas.yml`, `ci-staging.yml`) were
retired — see [GITHUB-ACTIONS-RETIREMENT.md](./GITHUB-ACTIONS-RETIREMENT.md).
Load-bearing gates today are `.githooks/` plus manual / Railway deploy.

**Web (app-web):** browser traffic uses same-origin `/ingest`, reverse-proxied
by `apps/app/nginx.conf.template` to PostHog US. Native still talks to
`EXPO_PUBLIC_POSTHOG_HOST` directly.

## Verification

1. Build with secrets set on expo.dev.
2. Launch app, trigger a tracked screen/event.
3. Confirm event in PostHog project dashboard.
