# Seed schema-defaulted fields explicitly when inserting with the raw driver

- Lesson: When a gate tests a field that has a Mongoose schema default (such as `lifecycle_transition_version` default `0`), seed that default value explicitly in raw-driver fixtures.
- Why: Raw-driver inserts skip Mongoose schema defaults, so #6968's seeds left the field absent (hitting the `NaN` path) and left the version-0 boundary of the worker's handoff gate untested.
- Source: #6968 (`notes/reviews/6968-7a3f7d0.md`)
