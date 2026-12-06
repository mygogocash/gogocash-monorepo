# A new script under apps/api/scripts needs its script inventory row in the same PR

- Lesson: A PR that adds a file under `apps/api/scripts` (for example `apps/api/scripts/migrate-commerce-cart-active-index.ts`) must run `npm run audit:script-inventory -w gogocash-api` and commit both `docs/migration/script-inventory.json` and `.md`. Its local checks must include `src/audit`, not only the module it touches; `npx jest --shard=1/3 --listTests` shows that the inventory spec runs in shard 1.
- Why: On #7843 the new migrate script had no inventory row, so `src/audit/script-inventory.spec.ts` failed 2 tests in CI shard 1/3 and turned the CI gate red; the builder had run `npm test -- src/catalog` only.
- Source: #7843 (fix round 1, review M1)
