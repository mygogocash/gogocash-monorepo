# Prove new founder-lock globs match no apps/api/src path

- Lesson: When adding globs to `founderLocked` in `scripts/risk-tier.config.json`, prove they match zero paths under `apps/api/src`.
- Why: `stage-1-modules.ts` and `mixed-object-id-collections.spec.ts` read `founderLocked` globs, and CI only runs them when `apps/api` changes, so a glob matching an API path fails later API PRs unseen.
- Source: #6986 (`notes/reviews/6986-fcf6337.md`)
