# PostHog native verification

Native builds use `posthog-react-native` with keys from `EXPO_PUBLIC_POSTHOG_KEY` and `EXPO_PUBLIC_POSTHOG_HOST`, inlined at **EAS build time** from **EAS secrets / environment variables on expo.dev** — not from `$VAR` placeholders in `eas.json`.

## EAS setup

```bash
cd apps/app
eas secret:create --name EXPO_PUBLIC_POSTHOG_KEY --value ... --type string
eas secret:create --name EXPO_PUBLIC_POSTHOG_HOST --value https://us.i.posthog.com --type string
```

`eas.json` profiles do **not** embed PostHog keys.

The native client explicitly disables automatic lifecycle capture and session
replay. Feature-flag preload stays enabled because the app now has a real
reactive UI-flag consumer; disabling preload without adding a lazy reload would
silently strand that consumer.

For **OTA updates**, PostHog keys are inlined by `eas update` from the EAS
environment / secrets on expo.dev (same names as above). The old GitHub Actions
lanes that did this (`deploy-app-native-eas.yml`, `ci-staging.yml`) were
retired — see [GITHUB-ACTIONS-RETIREMENT.md](./GITHUB-ACTIONS-RETIREMENT.md).
Load-bearing gates today are `.githooks/` plus manual / Railway deploy.

**Web (app-web):** browser traffic uses same-origin `/ingest`, reverse-proxied
by `apps/app/nginx.conf.template` to PostHog US. Native still talks to
`EXPO_PUBLIC_POSTHOG_HOST` directly.

## Verification

1. Build with the reviewed EAS environment and record the exact build ID.
2. Accept analytics consent, launch the app, and trigger a tracked screen/event.
3. Confirm the event in the expected production project.
4. Deny analytics consent on a clean install and confirm no event is emitted.
5. Record device/OS, source SHA, build ID, consent state, event name, and
   dashboard evidence in `docs/store-release-checklist.md`.
