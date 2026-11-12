# A tool that runs in the API image cannot read repo-root files, so pin a snapshot and test it against the file

- Lesson: `apps/api/Dockerfile` ships `apps/api` (its `scripts/` and `src/` included) and `packages` to the runtime image, not the repo-root `scripts/`. A script that must run there, such as `audit:mixed-object-id-collections` through the swc require hook, cannot read `scripts/risk-tier.config.json`. Keep what it needs as a constant beside the code, and add a spec that recomputes the constant from the real file with the real function (here `evaluateFounderLock` from `scripts/risk-tier.mjs`) and fails when the two differ.
- Why: A read of the root file would throw in the container or be skipped, and a tool meant to leave the founder-locked collections out would then count them. A constant with no spec drifts the first time the config adds a lock.
- Source: #2867 (per-collection count tool)
