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

Publish only from a clean commit that exists on the reviewed remote branch.
Record the exact source SHA, update group, runtime, channel, and platforms.
A successful publish is delivery evidence, not acceptance: test Google login,
phone login, logout, relaunch, and account switching on physical iOS and Android
devices before calling the incident resolved.

The validator compares one-way SHA-256 pins for the reviewed production public
Firebase API/app IDs, Google web/iOS OAuth client IDs, and PostHog project key.
It never prints the raw EAS values.

The validator also requires every `EXPO_PUBLIC_*` value in the lane's `eas.json`
build profile (`extends` resolved) to equal the EAS environment value. A store
build bakes that profile in, but an update reads only the EAS environment, so a
value set in only one of them flips its feature between the binary and every
update. On 2026-11-13 the first 1.0.13 update went out without the 16 values
that lived only in `eas.json`: Involve Xtra shops showed (only the literal `"0"`
hides them) and iOS rewarded ads turned off (no unit) until it was rolled back.
When you change a public value in `build.production.env`, set the same value in
the EAS production environment before the next OTA.

A publish that cannot use the wrapper (a release-lane OTA from a `release/*`
branch, where the wrapper's HEAD rule cannot hold) runs the wrapper's three
checks by hand from `apps/app` on that branch first: the channel proof,
`eas env:exec production "GOGOCASH_OTA_CHANNEL=production GOGOCASH_OTA_PLATFORM=all node ../../scripts/validate-production-mobile-ota-env.mjs"`,
and the runtime audience check.

Run the validator that is committed on the branch you are publishing. The
validator copy and `apps/app/eas.json` must both come from that branch: the
validator reads the `apps/app/eas.json` of the checkout it lives in, so main's
validator run from a main checkout compares against main's `eas.json`, not the
one the store build used. The `eas.json` check is on `main`; a `release/*`
branch has it only if it was ported there, so do not assume it.

Once that run has passed, add a negative control: run the validator once more
with one pinned key removed from the environment, a key that this branch's
`build.production.env` sets, for example `EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS`:
`eas env:exec production "env -u EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS GOGOCASH_OTA_CHANNEL=production GOGOCASH_OTA_PLATFORM=all node ../../scripts/validate-production-mobile-ota-env.mjs"`.
A refusal that names the key is required. If it accepts, that branch's
validator is stale and the publish stops.

## After publishing an update

```bash
cd apps/app
eas update:list --branch production --limit 5
eas channel:insights production
eas update:insights <update-group-id>
# Compare the update's config with each store build it targets. Expect only
# font paths (they carry the checkout folder) and, on iOS, the generated ios/
# folder to differ; any other expoConfig key means the publish env drifted.
eas fingerprint:compare --build-id <store-build-id> --environment production
```

Use `eas-update-insights` skill for interpreting rollout health.

## Rollback

1. **Republish previous bundle** — `eas update:republish --group <previous-group-id> --branch production`
2. **Or repoint channel** — publish a known-good update with `--message "rollback: ..."`
3. **Or return to the store bundle**: from `apps/app`, run
   `EXPO_PUBLIC_EAS_PROJECT_ID=0039c25f-f88e-491d-8da9-85b8d6e66558 eas update:roll-back-to-embedded --branch production --runtime-version <runtime> --platform <ios|android|all>`.
   Without that variable `app.config.js` drops `updates.url`, and the command
   fails with "Cannot automatically write to dynamic config".

## Weekly operator checklist

- [ ] `eas channel:insights production` — error rate below team threshold
- [ ] Compare crash-free sessions in Sentry (when native plugin enabled)
- [ ] Document any rollback in incident log

## Staging OTAs are retired

Since 13 Nov 2026 nothing publishes to the `staging` or `beta` channels, and
testers get a new build instead of an update. `scripts/ota-update-staging.sh`
was removed then, and the GitHub workflows that once published staging updates
(`ci-staging.yml`, `deploy-app-native-eas.yml`) were deleted on 25 Jul 2026
(`878fa3308`). The last staging update targeted runtime 0.6.0.

Two gaps would make a staging update unsafe today:

- The EAS `preview` environment lacks most public values the `preview` build
  profile pins in `eas.json`, the Google client IDs, native OAuth providers and
  LINE channel ID among them. An update reads only the EAS environment, so it
  would break sign-in on the tester build.
- The `staging` channel serves `preview` builds and `closedtest` /
  `staging-gogopass` builds, whose pinned values differ, so no single update
  can match them all.

Bringing staging updates back needs both fixed first, plus a parity check like
the production one.

## Related

- [ota-smoke.md](./ota-smoke.md) — first-time OTA verification
- [mobile-expo-delegation-plan.md](./mobile-expo-delegation-plan.md) — Phase 1–2
