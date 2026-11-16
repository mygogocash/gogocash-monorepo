# Regenerate migration inventories on merge conflicts, never hand-edit

- Lesson: When a PR conflicts with `main` only in generated migration inventories (the combined lists that existed before #6667), merge `main` taking either side of those files, regenerate via `npm run audit:call-sites -w gogocash-api`, `npm run audit:mongo-feature-inventory -w gogocash-api`, and `npm run audit:transaction-inventory -w gogocash-api` (never hand-edit), and check with `npm test -w gogocash-api -- --no-cache src/audit`. For the lint list in `scripts/lint-model-injection.mjs`, keep both sides. Pushing that merge also starts CI.
- Why: Hand-editing generated inventory files drifts from the audit generators and fails `src/audit`, whereas taking either side and regenerating reconciles cleanly; dropping one side in `scripts/lint-model-injection.mjs` loses another PR's lint entries.
- Source: #6613, #6620, #6628, #6643, #6647, #6649
