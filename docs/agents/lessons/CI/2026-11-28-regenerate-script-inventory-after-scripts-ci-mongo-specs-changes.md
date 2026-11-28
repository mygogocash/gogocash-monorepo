# Regenerate docs/migration/script-inventory.{json,md} when scripts/ci/mongo-specs.mjs callers change

- Lesson: Regenerate `docs/migration/script-inventory.{json,md}` in the batch-ending PR whenever `scripts/ci/mongo-specs.mjs` gains or changes callers.
- Why: On `main` `7aa797b02` and `#7123`'s head, plain `npm run audit:script-inventory` already produces a two-file diff (`scripts/ci/mongo-specs.mjs` gained caller `"document"`), which a reviewer can mistake for PR drift.
- Source: #7123 (`notes/reviews/7123-88196d0.md`)
