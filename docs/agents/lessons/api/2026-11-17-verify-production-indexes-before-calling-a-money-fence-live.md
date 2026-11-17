# Verify production indexes read-only before calling a unique-index money fence live

- Lesson: Before declaring a fix or money fence live when its safety depends on a unique index, run a read-only `listIndexes` check (returning booleans only) to confirm the index exists in production.
- Why: Schemas ship with `autoIndex` disabled, so `#6714`'s double-billing guard required `uniq_attribution_conversion_confirm`, yet a read-only check for `#6721` found 0 of 6 sponsor indexes present in production.
- Source: #6714, #6721
