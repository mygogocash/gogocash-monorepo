# Never rewind the `production` branch to roll back a release

- Lesson: Contain a bad production release by restoring the previous deployment or image digest, then roll forward by reverting on `main` and promoting through `preview`; never force-push or rewind `production`.
- Why: Rewinding `production` breaks the fast-forward-only lane rule and does not hold, because the next `preview` promote ships the bad commit again.
- Source: #6366
