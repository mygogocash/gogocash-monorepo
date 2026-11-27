# Seed contract targets without fields matched by `$nin` or `$ne`

- Lesson: When a port filter relies on MongoDB matching an absent field via `$nin` or `$ne` (such as `ACTIVE_OFFER_FILTER` matching legacy offers without `status`, `disabled`, or `partner_availability`), include a target row in the contract test that omits each such field and must match, so an adapter or SQL store with `NOT IN` / `<>` NULL-exclusion semantics fails by an answer.
- Why: On `#6916`, `liveOfferSeed` populated `status`, `disabled`, and `partner_availability` on every seeded row, allowing `$nin` / `$ne` mutants that excluded missing fields (`{ $nin: [..., null] }`) to pass both the MongoDB and stand-in contract suites.
- Source: #6916 (`apps/api/src/involve/involve-tracking-liveness.port.contract.ts`)
