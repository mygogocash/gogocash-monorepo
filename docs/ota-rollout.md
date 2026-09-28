# OTA rollout and monitoring

Operational guide for EAS Update channels on GoGoCash mobile.

**Channels** (see `apps/app/eas.json`):

| Build profile | Channel       | Typical use                    |
| ------------- | ------------- | ------------------------------ |
| `development` | `development` | Dev client internal QA         |
| `preview`     | `staging`     | Staging API + internal testers |
| `production`  | `production`  | Store builds                   |
| `production-closed` | `production-closed` | Production-backed Android closed cohort |

## Production OTA — required environment

Always publish production updates with EAS server env so `EXPO_PUBLIC_*`
are inlined into the JS bundle **and** written into the update manifest
`extra` (via `app.config.js`):

```bash
# Run from the repository root. The wrapper requires a clean checkout whose
# HEAD equals origin/main, origin/preview, and origin/production; validates the
# active one-to-one EAS channel mappings and server-side production environment;
# then publishes both platforms.
npm run mobile:ota:production -- production "…"
```

`--platform all` is intentional for the normal production lane: an auth patch
must not silently reach iOS while leaving a runtime-compatible Android store
binary behind. The closed-test cohort is a separate channel and needs its own
reviewed Android publish:

```bash
npm run mobile:ota:production -- production-closed "…"
```

Do not publish a production lane with raw `eas update`. The guarded wrapper is
the canonical path and prevents dirty/unpushed source, omitted EAS environment,
lane/platform drift, and staging Firebase/Google/PostHog identities.
It also fails closed unless `production` and `production-closed` are active and
each maps exclusively to its same-named EAS branch.

An update only reaches a binary when **platform, channel, and runtime version**
all match. `runtimeVersion` follows `appVersion`, so bumping `version` in
`apps/app/app.config.js` mints a NEW runtime that no installed binary has —
publishing into it prints "Published!", exits 0, and reaches nobody. That is not
hypothetical: it happened for a day and a half from 2026-08-10 (runtime 0.5.0,
no binary ever built), and again on 2026-08-13, when source sat at 0.6.0 while
the newest store binaries were 0.5.1.

The wrapper now proves the audience itself. Before publishing it reads the
declared runtime from `app.config.js`, lists that lane's finished builds, and
runs `scripts/check-ota-runtime-has-build.mjs`, which fails closed unless a
FINISHED build exists on the lane's channel at that runtime — both platforms for
`production`, android only for `production-closed`. A runtime bump therefore
requires a reviewed store build before any OTA can target it.

EAS **production** environment must include at least (same as `eas.json`
`build.production.env` for these keys):

| Variable | Value |
| -------- | ----- |
| `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE` | `backend` |
| `EXPO_PUBLIC_API_URL` | `https://api.gogocash.co` |
| `EXPO_PUBLIC_APP_ENV` | `production` |
| `EXPO_PUBLIC_FRONTEND_URL` | `https://app.gogocash.co` |
| `EXPO_PUBLIC_EAS_PROJECT_ID` | `0039c25f-f88e-491d-8da9-85b8d6e66558` |
| `EXPO_PUBLIC_GOOGLE_*` / Firebase / PostHog | production values |

`eas.json` profile `env` is used by **`eas build`**, not by
`eas update --environment`. Missing `ACCOUNT_DATA_SOURCE` on the EAS
environment historically baked fixtures into the OTA → login toast
**Coming soon**. Missing Google IDs now fail closed with a safe configuration
error; native Safari auth handoff is disabled because a custom-scheme callback
cannot authenticate the initiating app.

Omitting `--environment production` has the same empty-Google failure.
Staging OTAs should use `--environment preview` the same way.

Publish only from a clean commit that exists on the reviewed remote branch.
Record the exact source SHA, update group, runtime, channel, and platforms.
A successful publish is delivery evidence, not acceptance: test Google login,
phone login, logout, relaunch, and account switching on physical iOS and Android
devices before calling the incident resolved.

The validator compares one-way SHA-256 pins for the reviewed production public
Firebase API/app IDs, Google web/iOS OAuth client IDs, and PostHog project key.
It never prints the raw EAS values.

## After publishing an update

```bash
cd apps/app
eas update:list --branch production --limit 5
eas channel:insights production
eas update:insights <update-group-id>
```

Use `eas-update-insights` skill for interpreting rollout health.

## Rollback

1. **Republish previous bundle** — `eas update:republish --group <previous-group-id> --branch production`
2. **Or repoint channel** — publish a known-good update with `--message "rollback: ..."`

## Weekly operator checklist

- [ ] `eas channel:insights production` — error rate below team threshold
- [ ] Review new handled-exception issues in PostHog Error Tracking
- [ ] Compare native crash rates in EAS Observe, Play Console (Android vitals)
  and App Store Connect / Xcode Organizer
- [ ] Confirm latest staging OTA matches expected `github.sha` from CI
- [ ] Document any rollback in incident log

## CI automation

- Manual: `.github/workflows/deploy-app-native-eas.yml` → action `update`;
  the workflow requires a completed successful `ci-staging.yml` push run for
  the exact staging SHA, including its successful aggregate and mobile app
  jobs.
- On a `staging` push with app changes, `ci-staging.yml` calls the same hardened
  workflow only after the reusable app CI gate succeeds. It supplies the exact
  caller run ID; publishing requires the active `staging` channel to map only
  to the `staging` branch and must return exactly one Android and one iOS update
  sharing one group/runtime.

Manual and automatic staging EAS actions share one non-canceling queue. After
the job acquires it, it rejects a SHA that is no longer the current staging
head. All four required Firebase variables must be present before publishing;
their values are not logged.

## Related

- [ota-smoke.md](./ota-smoke.md) — first-time OTA verification
- [mobile-expo-delegation-plan.md](./mobile-expo-delegation-plan.md) — Phase 1–2
