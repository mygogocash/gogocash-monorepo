---
name: gogocash-eas-release
description: >
  Cut an EAS build of the GoGoCash mobile app (apps/app) and submit it to the
  Google Play Closed Alpha track. Use when the task is to "cut a build", "ship to
  alpha", produce a new Android build, run eas build/submit, or when version
  codes or the closed test track come up.
---

# Cut an EAS build → Play Closed Alpha

Android release builds of `apps/app` go out through EAS to the Play **Closed
Alpha** track. Profiles are defined in `apps/app/eas.json`.

## The flow

```bash
cd apps/app
eas login                                        # auth first if not already signed in
eas build   -p android --profile production-closed
eas submit  -p android --profile production-closed
```

- **`production-closed` build profile** — `channel: production-closed`,
  `extends: production`.
- **`production-closed` submit profile** — Android, `track: alpha`,
  `releaseStatus: completed` → the Play **Closed Alpha** track.
- To ship an already-finished build instead of the latest, pass its build id to
  `eas submit`.

## Version codes

The Play **version code auto-increments remotely** — the human "build number" you
say out loud is not the version code. (A build referred to as "74" landed as
version code 76.) Don't hand-set version codes; let EAS increment them.

## Notes

- Credentials (Play service account, signing keys) live in EAS, not the repo —
  reference them by name only, never print or commit them.
- Production-track access on Google Play is separate from Closed Alpha access.
- Related label for tickets: `eas-build`.
- Other build/submit profiles exist in `eas.json` (`preview`, `closedtest`,
  `beta`, `production`, `production-internal`, `production-gogopass`,
  `gototrack`) — use `production-closed` for the standard Closed Alpha release.
