# Seed fixture rows in the full document shape that production writes

- Lesson: Populate seeded fixture rows with every field production sets on creation (such as `event_kind`, `replay_generation`, `projection_version`, and `source_payload_hash`) rather than minimal stub fields.
- Why: Minimal seeds missing those fields on #6905 step 68 dropped out of every predicate and pinned nothing.
- Source: #6905 (`notes/reviews/6905-6f373b6.md`)
