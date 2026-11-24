# Check regenerated inventories with the compare specs

- Lesson: A read-only reviewer checks a PR's regenerated inventories by running the specs that compare the committed rows with a fresh scan (`call-site-inventory.spec.ts`, `mongo-feature-inventory.spec.ts`, `mongo-feature-rows.spec.ts`, `stage-1-modules.spec.ts`), not the `npm run audit:*` generators.
- Why: On #6857 those specs are 145 tests, about 9 seconds, and no database. The generators write into tracked docs and migration files.
- Source: #6857 (inventory compare), 21 Nov 2026
