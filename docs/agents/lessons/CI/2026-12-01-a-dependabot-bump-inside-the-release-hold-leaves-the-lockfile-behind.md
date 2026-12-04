# A Dependabot bump inside the release hold leaves the lockfile behind

- Lesson: When Dependabot raises a root override, check that every lockfile copy moved to the new version. If the version is younger than `min-release-age=7`, npm keeps the old copy without an error, and `npm install --package-lock-only` does not fix it. Pin the newest release that has cleared the hold and fixes the alerts, then run `npm update <name> --package-lock-only`.
- Why: #7340 raised the hono override to 4.13.23, published four days earlier, and the lockfile stayed on 4.13.13, below the 4.13.16 fix for alerts #212-#216. `npm ls hono` reported the copy as invalid, yet CI passed. The hygiene contract now requires every hono copy to equal the override.
- Source: #7340
